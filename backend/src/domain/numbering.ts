/**
 * 業務番号の書式（docs/design/04_データベース設計.md §4 採番ルール）。
 * 連番の払い出し（number_sequences の更新）は DB 層で行い、ここは書式だけを扱う。
 */
import { DomainError } from './errors.js';

export type NumberKind = 'C' | 'R' | 'Q' | 'O' | 'W' | 'S' | 'I' | 'P' | 'J';

/** number_sequences.sequence_key との対応 */
export const SEQUENCE_KEYS: Readonly<Record<NumberKind, string>> = {
  C: 'CUSTOMER',
  R: 'CASE',
  Q: 'QUOTE',
  O: 'ORDER',
  W: 'WORK_ORDER',
  S: 'SHIPMENT',
  I: 'INVOICE',
  P: 'PAYMENT',
  J: 'JOURNAL',
};

/** 連番の最小桁数。超えたら桁を増やす（R2612-10000）。 */
const DIGITS: Readonly<Record<NumberKind, number>> = {
  C: 5,
  R: 4,
  Q: 4,
  O: 4,
  W: 4,
  S: 4,
  I: 4,
  P: 4,
  J: 5,
};

/** 年月でリセットするか（顧客コード C だけしない） */
export function resetsMonthly(kind: NumberKind): boolean {
  return kind !== 'C';
}

/**
 * 採番の期間キー（number_sequences.period）。`YYMM`、リセットしないものは `-`。
 * date は `YYYY-MM-DD`（業務日付）。
 * 【仮定】日時（UTC）から業務日付（日本時間）への変換は呼び出し側で行ってから渡す。
 */
export function periodKey(kind: NumberKind, date: string): string {
  if (!resetsMonthly(kind)) return '-';
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(date);
  if (!m) throw new DomainError('INVALID_DATE', `日付の形式が不正です: ${date}`);
  return `${m[1]!.slice(2)}${m[2]!}`;
}

/** 業務番号を組み立てる。例: formatNumber('R', '2026-12-09', 1) → 'R2612-0001'。C は date を使わない。 */
export function formatNumber(kind: NumberKind, date: string, seq: number): string {
  if (!Number.isInteger(seq) || seq < 1) {
    throw new DomainError('INVALID_SEQUENCE', `連番は1以上の整数です: ${seq}`);
  }
  const body = String(seq).padStart(DIGITS[kind], '0');
  if (!resetsMonthly(kind)) return `${kind}${body}`;
  return `${kind}${periodKey(kind, date)}-${body}`;
}

/** 見積番号の版付き表示。例: formatQuoteDisplayNo('Q2612-0003', 2) → 'Q2612-0003-2' */
export function formatQuoteDisplayNo(quoteNo: string, revision: number): string {
  if (!Number.isInteger(revision) || revision < 1) {
    throw new DomainError('INVALID_REVISION', `版は1以上の整数です: ${revision}`);
  }
  // 【仮定】第1版は帳票に版を付けない（04 の例は第2版のみ記載）。
  return revision === 1 ? quoteNo : `${quoteNo}-${revision}`;
}

/** 書式どおりの番号か（移行データは書式が違ってもそのまま保存するため、判定の補助用）。 */
export function isValidNumber(kind: NumberKind, value: string): boolean {
  const d = DIGITS[kind];
  const re = resetsMonthly(kind)
    ? new RegExp(`^${kind}\\d{2}(0[1-9]|1[0-2])-\\d{${d},}$`)
    : new RegExp(`^${kind}\\d{${d},}$`);
  return re.test(value);
}
