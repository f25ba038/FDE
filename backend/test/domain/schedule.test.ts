import { describe, it, expect } from 'vitest';
import {
  assertNoConflict,
  canReservationTransition,
  confirmReservation,
  findConflicts,
  isExpired,
  overlaps,
  releaseReservation,
  type Reservation,
} from '../../src/domain/schedule.js';
import { DomainError } from '../../src/domain/errors.js';

const t = (s: string) => new Date(s);

function res(p: Partial<Reservation> & Pick<Reservation, 'plannedStart' | 'plannedEnd'>): Reservation {
  return { equipmentId: 1, status: 'CONFIRMED', ...p };
}

describe('schedule: overlaps', () => {
  it('重なる・重ならない・境界', () => {
    const a = { start: t('2026-12-10T09:00:00+09:00'), end: t('2026-12-10T12:00:00+09:00') };
    expect(overlaps(a, { start: t('2026-12-10T11:00:00+09:00'), end: t('2026-12-10T13:00:00+09:00') })).toBe(true);
    expect(overlaps(a, { start: t('2026-12-10T08:00:00+09:00'), end: t('2026-12-10T18:00:00+09:00') })).toBe(true);
    expect(overlaps(a, { start: t('2026-12-10T12:00:00+09:00'), end: t('2026-12-10T13:00:00+09:00') })).toBe(false);
    expect(overlaps(a, { start: t('2026-12-10T07:00:00+09:00'), end: t('2026-12-10T09:00:00+09:00') })).toBe(false);
  });
});

describe('schedule: findConflicts', () => {
  const existing: Reservation[] = [
    res({ id: 1, plannedStart: t('2026-12-10T09:00:00+09:00'), plannedEnd: t('2026-12-10T12:00:00+09:00') }),
    res({ id: 2, equipmentId: 2, plannedStart: t('2026-12-10T09:00:00+09:00'), plannedEnd: t('2026-12-10T12:00:00+09:00') }),
    res({ id: 3, status: 'RELEASED', plannedStart: t('2026-12-10T13:00:00+09:00'), plannedEnd: t('2026-12-10T15:00:00+09:00') }),
    res({ id: 4, status: 'DONE', plannedStart: t('2026-12-10T13:00:00+09:00'), plannedEnd: t('2026-12-10T15:00:00+09:00') }),
    res({
      id: 5,
      status: 'TENTATIVE',
      holdExpiresOn: '2026-12-09',
      plannedStart: t('2026-12-10T16:00:00+09:00'),
      plannedEnd: t('2026-12-10T17:00:00+09:00'),
    }),
  ];

  it('同じ設備で有効な予約とだけ衝突する', () => {
    const c = findConflicts(
      { equipmentId: 1, plannedStart: t('2026-12-10T10:00:00+09:00'), plannedEnd: t('2026-12-10T17:00:00+09:00') },
      existing,
    );
    expect(c.map((r) => r.id)).toEqual([1, 5]);
  });

  it('now を渡すと期限切れの仮押さえは除く', () => {
    const c = findConflicts(
      { equipmentId: 1, plannedStart: t('2026-12-10T10:00:00+09:00'), plannedEnd: t('2026-12-10T17:00:00+09:00') },
      existing,
      t('2026-12-10T08:00:00+09:00'),
    );
    expect(c.map((r) => r.id)).toEqual([1]);
  });

  it('自分自身の更新は衝突にしない', () => {
    expect(
      findConflicts(
        { id: 1, equipmentId: 1, plannedStart: t('2026-12-10T10:00:00+09:00'), plannedEnd: t('2026-12-10T11:00:00+09:00') },
        existing,
      ),
    ).toEqual([]);
  });

  it('衝突ありは SCHEDULE_CONFLICT、時刻逆転は INVALID_RANGE', () => {
    expect(() =>
      assertNoConflict(
        { equipmentId: 1, plannedStart: t('2026-12-10T10:00:00+09:00'), plannedEnd: t('2026-12-10T11:00:00+09:00') },
        existing,
      ),
    ).toThrowError(expect.objectContaining({ code: 'SCHEDULE_CONFLICT' }));
    expect(() =>
      findConflicts(
        { equipmentId: 1, plannedStart: t('2026-12-10T11:00:00+09:00'), plannedEnd: t('2026-12-10T11:00:00+09:00') },
        existing,
      ),
    ).toThrowError(DomainError);
  });
});

describe('schedule: isExpired', () => {
  const r = { status: 'TENTATIVE' as const, holdExpiresOn: '2026-12-10' };
  it('期限日の当日中は有効、翌日0時（日本時間）から期限切れ', () => {
    expect(isExpired(r, t('2026-12-10T23:59:59+09:00'))).toBe(false);
    expect(isExpired(r, t('2026-12-11T00:00:00+09:00'))).toBe(true);
  });
  it('TENTATIVE 以外・期限なしは期限切れにならない', () => {
    expect(isExpired({ status: 'CONFIRMED', holdExpiresOn: '2026-12-01' }, t('2026-12-20T00:00:00Z'))).toBe(false);
    expect(isExpired({ status: 'TENTATIVE', holdExpiresOn: null }, t('2026-12-20T00:00:00Z'))).toBe(false);
  });
});

describe('schedule: 予約の状態', () => {
  const base = res({ status: 'TENTATIVE', plannedStart: t('2026-12-10T09:00:00Z'), plannedEnd: t('2026-12-10T10:00:00Z') });
  it('確定・解放', () => {
    expect(confirmReservation(base).status).toBe('CONFIRMED');
    expect(releaseReservation(base).status).toBe('RELEASED');
    expect(releaseReservation({ ...base, status: 'IN_PROGRESS' }).status).toBe('IN_PROGRESS');
    expect(confirmReservation({ ...base, status: 'RELEASED' }).status).toBe('RELEASED');
  });
  it('遷移表', () => {
    expect(canReservationTransition('TENTATIVE', 'CONFIRMED')).toBe(true);
    expect(canReservationTransition('IN_PROGRESS', 'DONE')).toBe(true);
    expect(canReservationTransition('RELEASED', 'CONFIRMED')).toBe(false);
    expect(canReservationTransition('IN_PROGRESS', 'RELEASED')).toBe(false);
  });
});
