import { describe, it, expect } from 'vitest';
import {
  allocateSales,
  assertShippable,
  caseStatusAfterShipment,
  isOverShipment,
  nextSplitNo,
  remainingQuantity,
  renumberSplits,
  salesAmountForShipment,
  shippedTotal,
  type ShipmentLike,
} from '../../src/domain/splitDelivery.js';
import { DomainError } from '../../src/domain/errors.js';

const shipments: ShipmentLike[] = [
  { quantity: 300, status: 'SHIPPED' },
  { quantity: 200, status: 'CANCELLED' },
  { quantity: 400, status: 'SHIPPED' },
  { quantity: 100, status: 'PLANNED' },
];

describe('splitDelivery: 累計・残数', () => {
  it('SHIPPED だけを数える', () => {
    expect(shippedTotal(shipments)).toBe(700);
    expect(remainingQuantity(1000, shipments)).toBe(300);
  });

  it('過剰出荷の検出', () => {
    expect(isOverShipment(1000, shipments, 300)).toBe(false);
    expect(isOverShipment(1000, shipments, 301)).toBe(true);
    expect(() => assertShippable(1000, shipments, 300)).not.toThrow();
    expect(() => assertShippable(1000, shipments, 301)).toThrowError(
      expect.objectContaining({ code: 'OVER_SHIPMENT' }),
    );
    expect(() => assertShippable(1000, shipments, 0)).toThrowError(DomainError);
  });

  it('出荷後の案件状態', () => {
    expect(caseStatusAfterShipment(1000, [])).toBe('IN_PRODUCTION');
    expect(caseStatusAfterShipment(1000, shipments)).toBe('PARTIALLY_SHIPPED');
    expect(caseStatusAfterShipment(700, shipments)).toBe('SHIPPED');
  });
});

describe('splitDelivery: 分納回', () => {
  it('次の分納回は取消を除いた件数＋1', () => {
    expect(nextSplitNo([])).toBe(1);
    expect(nextSplitNo(shipments)).toBe(4);
  });

  it('振り直しは確定日時順、続けて予定', () => {
    const list: ShipmentLike[] = [
      { quantity: 1, status: 'PLANNED' },
      { quantity: 1, status: 'SHIPPED', shippedAt: new Date('2026-12-12T00:00:00Z') },
      { quantity: 1, status: 'CANCELLED' },
      { quantity: 1, status: 'SHIPPED', shippedAt: new Date('2026-12-10T00:00:00Z') },
    ];
    expect(renumberSplits(list)).toEqual([3, 2, null, 1]);
  });
});

describe('splitDelivery: 売上の按分（08 §2）', () => {
  it('通常回は切り捨て、最終回で端数を吸収', () => {
    expect(allocateSales(100000, 3, [1, 1, 1])).toEqual([33333, 33333, 33334]);
    expect(allocateSales(10000, 7, [3, 4])).toEqual([4285, 5715]);
  });

  it('合計は必ず受注金額に一致', () => {
    const r = allocateSales(123457, 1000, [333, 333, 334]);
    expect(r.reduce((a, b) => a + b, 0)).toBe(123457);
  });

  it('1回で全数なら受注金額そのもの', () => {
    expect(allocateSales(50000, 500, [500])).toEqual([50000]);
  });

  it('単発計算と不正入力', () => {
    expect(
      salesAmountForShipment({
        orderAmount: 100000,
        orderQuantity: 3,
        quantity: 1,
        previouslyShippedQuantity: 2,
        previousSalesTotal: 66666,
      }),
    ).toBe(33334);
    expect(() =>
      salesAmountForShipment({
        orderAmount: 100000,
        orderQuantity: 3,
        quantity: 2,
        previouslyShippedQuantity: 2,
        previousSalesTotal: 66666,
      }),
    ).toThrowError(expect.objectContaining({ code: 'OVER_SHIPMENT' }));
    expect(() => allocateSales(100, 10, [3, 3])).toThrowError(
      expect.objectContaining({ code: 'QUANTITY_MISMATCH' }),
    );
  });
});
