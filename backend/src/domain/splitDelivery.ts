/**
 * 分納の累計・残数・分納回、売上の按分。
 * 出典: 02_業務フロー_ToBe.md T07/T08/T13、04 shipments.split_no、08_会計設計.md §2。
 * 金額はすべて整数円（浮動小数点の金額は使わない）。
 */
import { DomainError } from './errors.js';

export type ShipmentStatus = 'PLANNED' | 'SHIPPED' | 'CANCELLED';

export interface ShipmentLike {
  id?: number;
  quantity: number;
  status: ShipmentStatus;
  /** 確定日時（分納回の振り直しの並び順に使う） */
  shippedAt?: Date | null;
}

function assertPositiveInt(n: number, name: string): void {
  if (!Number.isInteger(n) || n < 1) {
    throw new DomainError('INVALID_QUANTITY', `${name}は1以上の整数です: ${n}`);
  }
}

/** 確定済み（SHIPPED）出荷の累計数 */
export function shippedTotal(shipments: readonly ShipmentLike[]): number {
  return shipments.filter((s) => s.status === 'SHIPPED').reduce((sum, s) => sum + s.quantity, 0);
}

/** 残数＝受注部数−確定済み累計 */
export function remainingQuantity(orderQuantity: number, shipments: readonly ShipmentLike[]): number {
  return orderQuantity - shippedTotal(shipments);
}

/** 過剰出荷か（出荷数 > 残数） */
export function isOverShipment(
  orderQuantity: number,
  shipments: readonly ShipmentLike[],
  quantity: number,
): boolean {
  return quantity > remainingQuantity(orderQuantity, shipments);
}

/** 出荷数のチェック（T07 条件：1 ≤ 出荷数 ≤ 残数）。満たさなければ DomainError。 */
export function assertShippable(
  orderQuantity: number,
  shipments: readonly ShipmentLike[],
  quantity: number,
): void {
  assertPositiveInt(quantity, '出荷数');
  const remaining = remainingQuantity(orderQuantity, shipments);
  if (quantity > remaining) {
    throw new DomainError('OVER_SHIPMENT', `出荷数 ${quantity} が残数 ${remaining} を超えています`);
  }
}

/**
 * 出荷の確定・取消を反映したあとの案件状態（T07/T08/T13）。
 * 累計0なら IN_PRODUCTION、残数0なら SHIPPED、それ以外は PARTIALLY_SHIPPED。
 */
export function caseStatusAfterShipment(
  orderQuantity: number,
  shipments: readonly ShipmentLike[],
): 'IN_PRODUCTION' | 'PARTIALLY_SHIPPED' | 'SHIPPED' {
  const total = shippedTotal(shipments);
  if (total === 0) return 'IN_PRODUCTION';
  return total >= orderQuantity ? 'SHIPPED' : 'PARTIALLY_SHIPPED';
}

/** 次の分納回（登録時に採番）。【仮定】取消済みを除いた件数＋1。 */
export function nextSplitNo(shipments: readonly ShipmentLike[]): number {
  return shipments.filter((s) => s.status !== 'CANCELLED').length + 1;
}

/**
 * 分納回の振り直し（確定時）。SHIPPED を確定日時順に 1,2,3…、続けて PLANNED を入力順に振る。
 * CANCELLED は null。戻り値は入力と同じ並び。
 * 【仮定】shippedAt が同じ・未設定の場合は入力順を保つ。
 */
export function renumberSplits(shipments: readonly ShipmentLike[]): (number | null)[] {
  const indexed = shipments.map((s, i) => ({ s, i }));
  const shipped = indexed
    .filter((x) => x.s.status === 'SHIPPED')
    .sort((a, b) => (a.s.shippedAt?.getTime() ?? 0) - (b.s.shippedAt?.getTime() ?? 0) || a.i - b.i);
  const planned = indexed.filter((x) => x.s.status === 'PLANNED');
  const result: (number | null)[] = shipments.map(() => null);
  [...shipped, ...planned].forEach((x, n) => {
    result[x.i] = n + 1;
  });
  return result;
}

/**
 * 1回の出荷の売上金額（税抜・整数円）。08 §2：
 * - 通常：受注の税抜金額 × 出荷数 ÷ 受注部数（切り捨て）
 * - 最後の出荷（確定後の残数0）：受注の税抜金額 − それまでの売上合計（端数を吸収）
 */
export function salesAmountForShipment(params: {
  orderAmount: number;
  orderQuantity: number;
  quantity: number;
  previouslyShippedQuantity: number;
  previousSalesTotal: number;
}): number {
  const { orderAmount, orderQuantity, quantity, previouslyShippedQuantity, previousSalesTotal } = params;
  if (!Number.isInteger(orderAmount) || !Number.isInteger(previousSalesTotal)) {
    throw new DomainError('INVALID_AMOUNT', '金額は整数円です');
  }
  assertPositiveInt(orderQuantity, '受注部数');
  assertPositiveInt(quantity, '出荷数');
  if (previouslyShippedQuantity + quantity > orderQuantity) {
    throw new DomainError('OVER_SHIPMENT', '出荷数の累計が受注部数を超えています');
  }
  if (previouslyShippedQuantity + quantity === orderQuantity) {
    return orderAmount - previousSalesTotal;
  }
  // 【仮定】受注金額は 0 以上を想定。整数同士の積と商なので Math.floor で切り捨てる
  // （受注金額 × 部数 が Number.MAX_SAFE_INTEGER を超える規模は想定しない）。
  return Math.floor((orderAmount * quantity) / orderQuantity);
}

/** 分納計画全体の売上按分。合計は必ず受注金額に一致する。quantities の合計は受注部数と一致が必要。 */
export function allocateSales(
  orderAmount: number,
  orderQuantity: number,
  quantities: readonly number[],
): number[] {
  const sum = quantities.reduce((a, b) => a + b, 0);
  if (sum !== orderQuantity) {
    throw new DomainError('QUANTITY_MISMATCH', `分納数の合計 ${sum} が受注部数 ${orderQuantity} と一致しません`);
  }
  const out: number[] = [];
  let shipped = 0;
  let sales = 0;
  for (const q of quantities) {
    const amount = salesAmountForShipment({
      orderAmount,
      orderQuantity,
      quantity: q,
      previouslyShippedQuantity: shipped,
      previousSalesTotal: sales,
    });
    out.push(amount);
    shipped += q;
    sales += amount;
  }
  return out;
}
