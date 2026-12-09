/**
 * 日付の共通処理。業務日付は日本時間（Asia/Tokyo）の `YYYY-MM-DD` 文字列で扱う。
 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** Date（UTC）→ 日本時間の業務日付 `YYYY-MM-DD` */
export function toBusinessDate(date: Date = new Date()): string {
  return new Date(date.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/** 業務日付 `YYYY-MM-DD` → その日の 0:00（日本時間）を表す Date */
export function fromBusinessDate(date: string): Date {
  return new Date(`${date}T00:00:00+09:00`);
}
