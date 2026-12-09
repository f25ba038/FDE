import { describe, it, expect } from 'vitest';
import {
  CASE_TRANSITIONS,
  assertQuoteTransition,
  assertTransition,
  canQuoteTransition,
  canTransition,
  isQuoteEditable,
  nextStatuses,
  type CaseStatus,
  type Role,
} from '../../src/domain/caseStatus.js';
import { DomainError } from '../../src/domain/errors.js';

describe('caseStatus: 遷移表 T01〜T13', () => {
  const cases: [string, CaseStatus | null, CaseStatus, Role][] = [
    ['T01', null, 'RECEIVED', 'SALES'],
    ['T01', null, 'RECEIVED', 'CUSTOMER'],
    ['T02', 'RECEIVED', 'QUOTING', 'SALES'],
    ['T03', 'RECEIVED', 'LOST', 'SALES'],
    ['T03', 'QUOTING', 'LOST', 'SALES'],
    ['T04', 'QUOTING', 'ORDERED', 'SALES'],
    ['T05', 'ORDERED', 'IN_PRODUCTION', 'PRODUCTION'],
    ['T06', 'ORDERED', 'CANCELLED', 'SALES'],
    ['T06', 'IN_PRODUCTION', 'CANCELLED', 'SALES'],
    ['T07', 'IN_PRODUCTION', 'PARTIALLY_SHIPPED', 'SHIPPING'],
    ['T08', 'IN_PRODUCTION', 'SHIPPED', 'SHIPPING'],
    ['T08', 'PARTIALLY_SHIPPED', 'SHIPPED', 'SHIPPING'],
    ['T09', 'SHIPPED', 'INVOICED', 'ACCOUNTING'],
    ['T10', 'INVOICED', 'COMPLETED', 'ACCOUNTING'],
    ['T11', 'INVOICED', 'SHIPPED', 'ACCOUNTING'],
    ['T12', 'COMPLETED', 'INVOICED', 'ACCOUNTING'],
    ['T13', 'SHIPPED', 'PARTIALLY_SHIPPED', 'SHIPPING'],
    ['T13', 'SHIPPED', 'IN_PRODUCTION', 'SHIPPING'],
  ];

  it.each(cases)('%s: %s → %s（%s）は可能', (id, from, to, role) => {
    expect(canTransition(from, to, role)).toBe(true);
    expect(assertTransition(from, to, role)).toBe(id);
  });

  it('担当外のロールは FORBIDDEN_TRANSITION', () => {
    expect(canTransition('QUOTING', 'ORDERED', 'SHIPPING')).toBe(false);
    expect(() => assertTransition('QUOTING', 'ORDERED', 'SHIPPING')).toThrowError(DomainError);
    try {
      assertTransition('SHIPPED', 'INVOICED', 'SALES');
    } catch (e) {
      expect((e as DomainError).code).toBe('FORBIDDEN_TRANSITION');
    }
  });

  it('顧客は T01 以外できない', () => {
    expect(canTransition('RECEIVED', 'QUOTING', 'CUSTOMER')).toBe(false);
  });

  it('ADMIN はすべての遷移を代行できる', () => {
    for (const t of CASE_TRANSITIONS) {
      expect(canTransition(t.from, t.to, 'ADMIN')).toBe(true);
    }
  });

  it('表にない遷移は INVALID_STATUS_TRANSITION', () => {
    expect(canTransition('RECEIVED', 'ORDERED', 'ADMIN')).toBe(false);
    expect(canTransition('LOST', 'QUOTING', 'ADMIN')).toBe(false);
    expect(canTransition('CANCELLED', 'ORDERED', 'ADMIN')).toBe(false);
    expect(canTransition('PARTIALLY_SHIPPED', 'CANCELLED', 'SALES')).toBe(false);
    expect(() => assertTransition('RECEIVED', 'SHIPPED', 'ADMIN')).toThrowError(
      expect.objectContaining({ code: 'INVALID_STATUS_TRANSITION' }),
    );
  });

  it('nextStatuses', () => {
    expect(nextStatuses(null)).toEqual(['RECEIVED']);
    expect(nextStatuses('RECEIVED').sort()).toEqual(['LOST', 'QUOTING']);
    expect(nextStatuses('IN_PRODUCTION').sort()).toEqual(['CANCELLED', 'PARTIALLY_SHIPPED', 'SHIPPED']);
    expect(nextStatuses('LOST')).toEqual([]);
    expect(nextStatuses('CANCELLED')).toEqual([]);
    expect(nextStatuses('COMPLETED')).toEqual(['INVOICED']);
  });
});

describe('caseStatus: 見積の副状態', () => {
  it('承認フロー', () => {
    expect(canQuoteTransition('DRAFT', 'PENDING_APPROVAL')).toBe(true);
    expect(canQuoteTransition('PENDING_APPROVAL', 'APPROVED')).toBe(true);
    expect(canQuoteTransition('PENDING_APPROVAL', 'DRAFT')).toBe(true);
    expect(canQuoteTransition('APPROVED', 'SENT')).toBe(true);
    expect(canQuoteTransition('SENT', 'ORDERED')).toBe(true);
    expect(canQuoteTransition('SENT', 'EXPIRED')).toBe(true);
  });

  it('不可の遷移はエラー', () => {
    expect(canQuoteTransition('DRAFT', 'ORDERED')).toBe(false);
    expect(canQuoteTransition('EXPIRED', 'ORDERED')).toBe(false);
    expect(() => assertQuoteTransition('ORDERED', 'SENT')).toThrowError(DomainError);
  });

  it('DRAFT だけ編集できる', () => {
    expect(isQuoteEditable('DRAFT')).toBe(true);
    expect(isQuoteEditable('SENT')).toBe(false);
  });
});
