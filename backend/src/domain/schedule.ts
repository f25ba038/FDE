/**
 * 工程予約（schedule_reservations）の重なり判定・期限切れ判定・状態遷移。
 * 出典: 02_業務フロー_ToBe.md（工程予約の状態表）、04_データベース設計.md schedule_reservations。
 */
import { DomainError } from './errors.js';

export type ReservationStatus = 'TENTATIVE' | 'CONFIRMED' | 'IN_PROGRESS' | 'DONE' | 'RELEASED';

/** 重なりチェックの対象となる状態 */
export const BLOCKING_STATUSES: readonly ReservationStatus[] = ['TENTATIVE', 'CONFIRMED', 'IN_PROGRESS'];

export interface Reservation {
  id?: number;
  caseId?: number;
  equipmentId: number;
  plannedStart: Date;
  plannedEnd: Date;
  status: ReservationStatus;
  /** 仮押さえの期限 `YYYY-MM-DD`（見積の有効期限） */
  holdExpiresOn?: string | null;
}

export interface TimeRange {
  start: Date;
  end: Date;
}

export type ReservationCandidate = Pick<Reservation, 'equipmentId' | 'plannedStart' | 'plannedEnd'> & {
  id?: number;
};

export function assertValidRange(r: TimeRange): void {
  if (!(r.end.getTime() > r.start.getTime())) {
    throw new DomainError('INVALID_RANGE', '予定終了日時は予定開始日時より後にしてください');
  }
}

/** 半開区間 [start, end) で重なるか。【仮定】終了と開始が同時刻なら重ならない。 */
export function overlaps(a: TimeRange, b: TimeRange): boolean {
  return a.start.getTime() < b.end.getTime() && b.start.getTime() < a.end.getTime();
}

export function isBlocking(status: ReservationStatus): boolean {
  return BLOCKING_STATUSES.includes(status);
}

/** `YYYY-MM-DD`（日本時間）を返す */
function toJstDate(d: Date): string {
  return new Date(d.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * 仮押さえが期限切れか。
 * 【仮定】期限日の当日中は有効、翌日0時（日本時間）から期限切れ（見積の「毎日0時」の期限切れ処理に合わせる）。
 * TENTATIVE 以外・期限なしは期限切れにならない。
 */
export function isExpired(r: Pick<Reservation, 'status' | 'holdExpiresOn'>, now: Date): boolean {
  if (r.status !== 'TENTATIVE' || !r.holdExpiresOn) return false;
  return toJstDate(now) > r.holdExpiresOn;
}

/**
 * candidate と同じ設備で時間が重なる既存予約を返す。
 * 自分自身（同じ id）と、重なり対象外の状態（DONE・RELEASED）は除く。
 * now を渡すと、期限切れの仮押さえ（まだ自動解放されていないもの）も除く。
 * 【仮定】同じ案件の予約同士でも同じ設備なら衝突として扱う。
 */
export function findConflicts(
  candidate: ReservationCandidate,
  existing: readonly Reservation[],
  now?: Date,
): Reservation[] {
  const range = { start: candidate.plannedStart, end: candidate.plannedEnd };
  assertValidRange(range);
  return existing.filter(
    (r) =>
      (candidate.id === undefined || r.id !== candidate.id) &&
      r.equipmentId === candidate.equipmentId &&
      isBlocking(r.status) &&
      !(now !== undefined && isExpired(r, now)) &&
      overlaps(range, { start: r.plannedStart, end: r.plannedEnd }),
  );
}

/** 衝突があれば DomainError（SCHEDULE_CONFLICT）を投げる。 */
export function assertNoConflict(
  candidate: ReservationCandidate,
  existing: readonly Reservation[],
  now?: Date,
): void {
  const c = findConflicts(candidate, existing, now);
  if (c.length > 0) {
    throw new DomainError('SCHEDULE_CONFLICT', `同じ設備の予約と時間が重なっています（${c.length}件）`);
  }
}

// ---- 予約の状態遷移 ----
const RESERVATION_TRANSITIONS: Readonly<Record<ReservationStatus, readonly ReservationStatus[]>> = {
  TENTATIVE: ['CONFIRMED', 'RELEASED'],
  // 【仮定】取消（T06）では CONFIRMED も解放する。作業中（IN_PROGRESS）以降は解放できない。
  CONFIRMED: ['IN_PROGRESS', 'RELEASED'],
  IN_PROGRESS: ['DONE'],
  DONE: [],
  RELEASED: [],
};

export function canReservationTransition(from: ReservationStatus, to: ReservationStatus): boolean {
  return RESERVATION_TRANSITIONS[from].includes(to);
}

export function assertReservationTransition(from: ReservationStatus, to: ReservationStatus): void {
  if (!canReservationTransition(from, to)) {
    throw new DomainError('INVALID_STATUS_TRANSITION', `工程予約の状態を ${from} から ${to} に変更できません`);
  }
}

/** 仮押さえを確定にする（受注登録 T04）。TENTATIVE 以外はそのまま返す。 */
export function confirmReservation<T extends Reservation>(r: T): T {
  return r.status === 'TENTATIVE' ? { ...r, status: 'CONFIRMED' } : r;
}

/** 解放する（失注 T03・取消 T06・期限切れ）。TENTATIVE / CONFIRMED のみ対象、それ以外はそのまま返す。 */
export function releaseReservation<T extends Reservation>(r: T): T {
  return r.status === 'TENTATIVE' || r.status === 'CONFIRMED' ? { ...r, status: 'RELEASED' } : r;
}
