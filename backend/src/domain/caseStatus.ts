/**
 * 案件の状態遷移（docs/design/02_業務フロー_ToBe.md §3.2〜3.3 の T01〜T13）。
 * ここでは「どの状態から・どの状態へ・誰が」だけを判定する。
 * 個別条件（失注理由の入力、残数0 など）は呼び出し側のサービスで確認する。
 */
import { DomainError } from './errors.js';

export const CASE_STATUSES = [
  'RECEIVED',
  'QUOTING',
  'ORDERED',
  'IN_PRODUCTION',
  'PARTIALLY_SHIPPED',
  'SHIPPED',
  'INVOICED',
  'COMPLETED',
  'LOST',
  'CANCELLED',
] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const ROLES = ['CUSTOMER', 'SALES', 'PRODUCTION', 'ACCOUNTING', 'SHIPPING', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

export interface CaseTransition {
  id: string;
  /** null = 新規作成 */
  from: CaseStatus | null;
  to: CaseStatus;
  roles: readonly Role[];
}

export const CASE_TRANSITIONS: readonly CaseTransition[] = [
  { id: 'T01', from: null, to: 'RECEIVED', roles: ['SALES', 'CUSTOMER'] },
  { id: 'T02', from: 'RECEIVED', to: 'QUOTING', roles: ['SALES'] },
  { id: 'T03', from: 'RECEIVED', to: 'LOST', roles: ['SALES'] },
  { id: 'T03', from: 'QUOTING', to: 'LOST', roles: ['SALES'] },
  { id: 'T04', from: 'QUOTING', to: 'ORDERED', roles: ['SALES'] },
  { id: 'T05', from: 'ORDERED', to: 'IN_PRODUCTION', roles: ['PRODUCTION'] },
  { id: 'T06', from: 'ORDERED', to: 'CANCELLED', roles: ['SALES'] },
  { id: 'T06', from: 'IN_PRODUCTION', to: 'CANCELLED', roles: ['SALES'] },
  { id: 'T07', from: 'IN_PRODUCTION', to: 'PARTIALLY_SHIPPED', roles: ['SHIPPING'] },
  { id: 'T08', from: 'IN_PRODUCTION', to: 'SHIPPED', roles: ['SHIPPING'] },
  { id: 'T08', from: 'PARTIALLY_SHIPPED', to: 'SHIPPED', roles: ['SHIPPING'] },
  { id: 'T09', from: 'SHIPPED', to: 'INVOICED', roles: ['ACCOUNTING'] },
  { id: 'T10', from: 'INVOICED', to: 'COMPLETED', roles: ['ACCOUNTING'] },
  { id: 'T11', from: 'INVOICED', to: 'SHIPPED', roles: ['ACCOUNTING'] },
  { id: 'T12', from: 'COMPLETED', to: 'INVOICED', roles: ['ACCOUNTING'] },
  { id: 'T13', from: 'SHIPPED', to: 'PARTIALLY_SHIPPED', roles: ['SHIPPING'] },
  { id: 'T13', from: 'SHIPPED', to: 'IN_PRODUCTION', roles: ['SHIPPING'] },
  // 【仮定】分納途中（PARTIALLY_SHIPPED）で唯一の確定済み出荷を取り消すと残数が全数に戻るため
  // IN_PRODUCTION へ戻す。02 の表には明記がないが T13 と同じ扱いとする。
  { id: 'T13', from: 'PARTIALLY_SHIPPED', to: 'IN_PRODUCTION', roles: ['SHIPPING'] },
];

/** 終了状態（状態図の終端）。COMPLETED は T12 で戻れる。 */
export const TERMINAL_STATUSES: readonly CaseStatus[] = ['LOST', 'CANCELLED', 'COMPLETED'];

export function findTransition(from: CaseStatus | null, to: CaseStatus): CaseTransition | undefined {
  return CASE_TRANSITIONS.find((t) => t.from === from && t.to === to);
}

/**
 * 遷移できるか。
 * 【仮定】ADMIN（システム管理者）はすべての遷移を代行できる。CUSTOMER は T01（見積依頼）のみ。
 */
export function canTransition(from: CaseStatus | null, to: CaseStatus, role: Role): boolean {
  const t = findTransition(from, to);
  if (!t) return false;
  return role === 'ADMIN' || t.roles.includes(role);
}

/** 遷移できなければ DomainError を投げる。できれば遷移番号（T01 など）を返す。 */
export function assertTransition(from: CaseStatus | null, to: CaseStatus, role: Role): string {
  const t = findTransition(from, to);
  if (!t) {
    throw new DomainError(
      'INVALID_STATUS_TRANSITION',
      `案件の状態を ${from ?? '(新規)'} から ${to} に変更できません`,
    );
  }
  if (role !== 'ADMIN' && !t.roles.includes(role)) {
    throw new DomainError(
      'FORBIDDEN_TRANSITION',
      `${role} は ${t.id}（${from ?? '(新規)'} → ${to}）を行えません`,
    );
  }
  return t.id;
}

/** from から遷移できる状態の一覧（ロールは問わない）。 */
export function nextStatuses(from: CaseStatus | null): CaseStatus[] {
  return [...new Set(CASE_TRANSITIONS.filter((t) => t.from === from).map((t) => t.to))];
}

// ---- 見積（quotes.status）副状態：02 の見積状態図 ----
export const QUOTE_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'SENT',
  'ACCEPTED',
  'ORDERED',
  'EXPIRED',
  'SUPERSEDED',
  'LOST',
] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

const QUOTE_TRANSITIONS: Readonly<Record<QuoteStatus, readonly QuoteStatus[]>> = {
  DRAFT: ['PENDING_APPROVAL', 'SENT', 'SUPERSEDED'],
  PENDING_APPROVAL: ['APPROVED', 'DRAFT'],
  APPROVED: ['SENT'],
  SENT: ['ACCEPTED', 'ORDERED', 'EXPIRED', 'SUPERSEDED', 'LOST'],
  // 【仮定】ACCEPTED の見積も案件失注時は LOST にする（T03「有効な見積を LOST に」）。
  ACCEPTED: ['ORDERED', 'SUPERSEDED', 'LOST'],
  EXPIRED: ['SUPERSEDED'],
  ORDERED: [],
  SUPERSEDED: [],
  LOST: [],
};

export function canQuoteTransition(from: QuoteStatus, to: QuoteStatus): boolean {
  return QUOTE_TRANSITIONS[from].includes(to);
}

export function assertQuoteTransition(from: QuoteStatus, to: QuoteStatus): void {
  if (!canQuoteTransition(from, to)) {
    throw new DomainError('INVALID_STATUS_TRANSITION', `見積の状態を ${from} から ${to} に変更できません`);
  }
}

/** 内容を変更できるのは DRAFT のときだけ。 */
export function isQuoteEditable(status: QuoteStatus): boolean {
  return status === 'DRAFT';
}
