import type { Prisma, PrismaClient } from '@prisma/client';
import {
  assertNoConflict,
  assertReservationTransition,
  assertValidRange,
  isExpired,
  overlaps,
  releaseReservation,
  BLOCKING_STATUSES,
  type Reservation,
  type ReservationStatus,
} from '../domain/schedule.js';
import { fromBusinessDate } from '../lib/date.js';
import { AppError } from '../plugins/errorHandler.js';

type Db = PrismaClient | Prisma.TransactionClient;
interface Actor {
  id: number;
  role: string;
}

export const reservationInclude = {
  case: { select: { caseNo: true, title: true } },
  equipment: { select: { name: true } },
} satisfies Prisma.ScheduleReservationInclude;

type ReservationRow = Prisma.ScheduleReservationGetPayload<{ include: typeof reservationInclude }>;

export function toReservation(r: ReservationRow, names: Map<number, string>) {
  return {
    id: r.id,
    caseId: r.caseId,
    caseNo: r.case.caseNo,
    caseTitle: r.case.title,
    workOrderId: r.workOrderId,
    equipmentId: r.equipmentId,
    equipmentName: r.equipment.name,
    processType: r.processType,
    purpose: r.purpose,
    assigneeUserId: r.assigneeUserId,
    assigneeUserName: r.assigneeUserId ? (names.get(r.assigneeUserId) ?? null) : null,
    plannedStart: r.plannedStart.toISOString(),
    plannedEnd: r.plannedEnd.toISOString(),
    actualStart: r.actualStart?.toISOString() ?? null,
    actualEnd: r.actualEnd?.toISOString() ?? null,
    status: r.status,
    holdExpiresOn: r.holdExpiresOn,
    note: r.note,
    version: r.version,
  };
}

async function names(db: Db, ids: (number | null | undefined)[]) {
  const list = [...new Set(ids.filter((x): x is number => typeof x === 'number'))];
  if (!list.length) return new Map<number, string>();
  const us = await db.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true } });
  return new Map(us.map((u) => [u.id, u.name]));
}

export async function reservationDto(db: Db, id: number) {
  const r = await db.scheduleReservation.findUniqueOrThrow({ where: { id }, include: reservationInclude });
  return toReservation(r, await names(db, [r.assigneeUserId]));
}

export interface SlotInput {
  equipmentId: number;
  processType: string;
  plannedStart: Date;
  plannedEnd: Date;
  assigneeUserId?: number | null;
  note?: string | null;
}

/** 同じ設備の重なりを確認する（allowsOverlap の設備は確認しない）。 */
async function checkConflict(db: Db, candidate: { id?: number; equipmentId: number; plannedStart: Date; plannedEnd: Date }) {
  assertValidRange({ start: candidate.plannedStart, end: candidate.plannedEnd });
  const eq = await db.equipment.findUnique({ where: { id: candidate.equipmentId } });
  if (!eq || !eq.isActive) {
    throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'equipmentId', message: '設備が見つかりません。' }]);
  }
  if (eq.allowsOverlap) return;
  const existing = await db.scheduleReservation.findMany({
    where: {
      equipmentId: candidate.equipmentId,
      status: { in: [...BLOCKING_STATUSES] },
      plannedStart: { lt: candidate.plannedEnd },
      plannedEnd: { gt: candidate.plannedStart },
    },
  });
  assertNoConflict(
    candidate,
    existing.map((r) => ({ ...r, status: r.status as ReservationStatus })),
    new Date(),
  );
}

const BEFORE_ORDER = new Set(['RECEIVED', 'QUOTING']);
const RESERVABLE = new Set(['RECEIVED', 'QUOTING', 'ORDERED', 'IN_PRODUCTION', 'PARTIALLY_SHIPPED']);

/** 予約を作る。受注前の案件は TENTATIVE（期限＝最新見積の有効期限）、受注後は CONFIRMED。 */
export async function insertReservation(
  db: Db,
  caseRow: { id: number; status: string },
  slot: SlotInput & { purpose?: string; workOrderId?: number | null },
) {
  if (!RESERVABLE.has(caseRow.status)) {
    throw new AppError('INVALID_STATE', 'この状態の案件には工程予約を追加できません。');
  }
  await checkConflict(db, slot);
  const tentative = BEFORE_ORDER.has(caseRow.status);
  let holdExpiresOn: string | null = null;
  if (tentative) {
    const q = await db.quote.findFirst({ where: { caseId: caseRow.id }, orderBy: [{ revision: 'desc' }, { id: 'desc' }] });
    holdExpiresOn = q?.validUntil ?? null;
  }
  return db.scheduleReservation.create({
    data: {
      caseId: caseRow.id,
      workOrderId: slot.workOrderId ?? null,
      equipmentId: slot.equipmentId,
      processType: slot.processType,
      purpose: slot.purpose ?? 'NORMAL',
      assigneeUserId: slot.assigneeUserId ?? null,
      plannedStart: slot.plannedStart,
      plannedEnd: slot.plannedEnd,
      status: tentative ? 'TENTATIVE' : 'CONFIRMED',
      holdExpiresOn,
      note: slot.note ?? null,
    },
  });
}

export async function listReservations(
  db: Db,
  q: { from: string; to: string; equipmentId?: number; caseId?: number; includeReleased: boolean },
) {
  const fromD = fromBusinessDate(q.from);
  const toD = new Date(fromBusinessDate(q.to).getTime() + 24 * 60 * 60 * 1000);
  const where: Prisma.ScheduleReservationWhereInput = {
    plannedStart: { lt: toD },
    plannedEnd: { gt: fromD },
  };
  if (q.equipmentId) where.equipmentId = q.equipmentId;
  if (q.caseId) where.caseId = q.caseId;
  if (!q.includeReleased) where.status = { not: 'RELEASED' };
  const rows = await db.scheduleReservation.findMany({
    where,
    include: reservationInclude,
    orderBy: [{ plannedStart: 'asc' }, { id: 'asc' }],
  });
  const n = await names(db, rows.map((r) => r.assigneeUserId));
  return { items: rows.map((r) => toReservation(r, n)) };
}

export async function createReservation(
  prisma: PrismaClient,
  input: SlotInput & { caseId: number; purpose: string; workOrderId?: number | null },
  actor: Actor,
) {
  const c = await prisma.case.findUnique({ where: { id: input.caseId } });
  if (!c) throw new AppError('NOT_FOUND', '案件が見つかりません。');
  const id = await prisma.$transaction(async (tx) => {
    const r = await insertReservation(tx, c, input);
    await tx.caseActivity.create({
      data: {
        caseId: c.id,
        type: 'SYSTEM',
        message: `工程予約を追加しました（${r.status}）`,
        actorUserId: actor.id,
        payload: JSON.stringify({ reservationId: r.id }),
      },
    });
    return r.id;
  });
  return reservationDto(prisma, id);
}

export async function updateReservation(
  prisma: PrismaClient,
  id: number,
  input: {
    version: number;
    equipmentId?: number;
    plannedStart?: Date;
    plannedEnd?: Date;
    assigneeUserId?: number | null;
    actualStart?: Date | null;
    actualEnd?: Date | null;
    note?: string | null;
  },
) {
  const r = await prisma.scheduleReservation.findUnique({ where: { id } });
  if (!r) throw new AppError('NOT_FOUND', '工程予約が見つかりません。');
  if (r.version !== input.version) throw new AppError('CONFLICT');
  const status = r.status as ReservationStatus;
  if (status === 'RELEASED' || status === 'DONE') {
    throw new AppError('INVALID_STATE', '解放済み・完了した予約は変更できません。');
  }
  const { version, ...data } = input;
  const next = {
    equipmentId: input.equipmentId ?? r.equipmentId,
    plannedStart: input.plannedStart ?? r.plannedStart,
    plannedEnd: input.plannedEnd ?? r.plannedEnd,
  };
  let newStatus: ReservationStatus = status;
  // 実績開始 → IN_PROGRESS、実績終了 → DONE（状態遷移は domain の関数で確認する）
  if (input.actualStart && status !== 'IN_PROGRESS') {
    assertReservationTransition(status, 'IN_PROGRESS');
    newStatus = 'IN_PROGRESS';
  }
  if (input.actualEnd) {
    if (!(input.actualStart ?? r.actualStart)) {
      throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'actualEnd', message: '実績開始を先に記録してください。' }]);
    }
    assertReservationTransition(newStatus, 'DONE');
    newStatus = 'DONE';
  }
  await prisma.$transaction(async (tx) => {
    if (input.equipmentId !== undefined || input.plannedStart || input.plannedEnd) {
      await checkConflict(tx, { id: r.id, ...next });
    }
    const res = await tx.scheduleReservation.updateMany({
      where: { id, version },
      data: { ...data, status: newStatus, version: { increment: 1 } },
    });
    if (res.count === 0) throw new AppError('CONFLICT');
  });
  return reservationDto(prisma, id);
}

export async function releaseReservationById(
  prisma: PrismaClient,
  id: number,
  input: { version: number; reason: string },
  actor: Actor,
) {
  const r = await prisma.scheduleReservation.findUnique({ where: { id } });
  if (!r) throw new AppError('NOT_FOUND', '工程予約が見つかりません。');
  if (r.version !== input.version) throw new AppError('CONFLICT');
  const status = r.status as ReservationStatus;
  assertReservationTransition(status, 'RELEASED');
  const next = releaseReservation({ ...r, status });
  await prisma.$transaction(async (tx) => {
    const res = await tx.scheduleReservation.updateMany({
      where: { id, version: input.version },
      data: { status: next.status, releasedReason: input.reason, version: { increment: 1 } },
    });
    if (res.count === 0) throw new AppError('CONFLICT');
    await tx.caseActivity.create({
      data: {
        caseId: r.caseId,
        type: 'SYSTEM',
        message: `工程予約を解放しました（${input.reason}）`,
        actorUserId: actor.id,
        payload: JSON.stringify({ reservationId: r.id }),
      },
    });
  });
  return reservationDto(prisma, id);
}

// ---------------- 空き枠 ----------------
const OPEN_HOUR = 9;
const CLOSE_HOUR = 18;

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export async function getAvailability(
  db: Db,
  q: { equipmentId: number; from: string; to: string; durationMinutes?: number },
) {
  const eq = await db.equipment.findUnique({ where: { id: q.equipmentId } });
  if (!eq) throw new AppError('NOT_FOUND', '設備が見つかりません。');
  if (q.to < q.from) {
    throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'to', message: '終了日は開始日以降にしてください。' }]);
  }
  const holidays = new Set(
    (await db.holiday.findMany({ where: { date: { gte: q.from, lte: q.to } } })).map((h) => h.date),
  );
  const rangeStart = fromBusinessDate(q.from);
  const rangeEnd = new Date(fromBusinessDate(q.to).getTime() + 24 * 60 * 60 * 1000);
  const now = new Date();
  const existing: Reservation[] = eq.allowsOverlap
    ? []
    : (
        await db.scheduleReservation.findMany({
          where: {
            equipmentId: eq.id,
            status: { in: [...BLOCKING_STATUSES] },
            plannedStart: { lt: rangeEnd },
            plannedEnd: { gt: rangeStart },
          },
        })
      )
        .map((r) => ({ ...r, status: r.status as ReservationStatus }))
        .filter((r) => !isExpired(r, now));

  const minMs = (q.durationMinutes ?? 0) * 60 * 1000;
  const freeSlots: { start: string; end: string }[] = [];
  // 【仮定】土日と holidays を休日とする。営業時間は 9:00-18:00（日本時間）
  for (let d = q.from; d <= q.to; d = addDays(d, 1)) {
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (dow === 0 || dow === 6 || holidays.has(d)) continue;
    const dayStart = new Date(`${d}T${String(OPEN_HOUR).padStart(2, '0')}:00:00+09:00`);
    const dayEnd = new Date(`${d}T${CLOSE_HOUR}:00:00+09:00`);
    const busy = existing
      .filter((r) => overlaps({ start: dayStart, end: dayEnd }, { start: r.plannedStart, end: r.plannedEnd }))
      .sort((a, b) => a.plannedStart.getTime() - b.plannedStart.getTime());
    let cursor = dayStart.getTime();
    const push = (s: number, e: number) => {
      if (e > s && e - s >= minMs) freeSlots.push({ start: new Date(s).toISOString(), end: new Date(e).toISOString() });
    };
    for (const b of busy) {
      push(cursor, Math.min(b.plannedStart.getTime(), dayEnd.getTime()));
      cursor = Math.max(cursor, b.plannedEnd.getTime());
    }
    push(cursor, dayEnd.getTime());
  }
  return { equipmentId: eq.id, equipmentName: eq.name, freeSlots };
}

