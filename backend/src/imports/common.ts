/**
 * 既存 Excel 取込の共通部品（行の表現・エラー・名寄せ）。
 */
import type { Prisma, PrismaClient } from '@prisma/client';
import type ExcelJS from 'exceljs';
import { nextNumber } from '../services/numberingService.js';

export type Db = PrismaClient | Prisma.TransactionClient;
export type Tx = Prisma.TransactionClient;

export const IMPORT_TYPES = ['ITEMS', 'CUSTOMERS_FROM_LEDGERS', 'RECEPTIONS', 'ORDERS', 'SHIPMENTS'] as const;
export type ImportType = (typeof IMPORT_TYPES)[number];

export interface ImportIssue {
  row: number;
  column: string | null;
  message: string;
  /** error の行は取り込まない。warning は取り込む（メッセージだけ残す） */
  level: 'error' | 'warning';
}

/** シートの1行（1行目の見出しは除く） */
export interface SheetRow {
  row: number;
  get(col: string): ExcelJS.CellValue;
}

/** 検証済みの1行。execute はトランザクションの中で呼ばれる */
export interface PlannedRow {
  row: number;
  execute(tx: Tx, ctx: ExecContext): Promise<void>;
}

export interface ExecContext {
  actorId: number;
  /** 顧客名から顧客を探し、無ければ作る（採番 C） */
  customerId(tx: Tx, name: string): Promise<number>;
}

export interface Importer {
  /** 1行目の見出し（列 → 見出し）。一致しなければ取込しない */
  headers: Record<string, string> | null;
  validate(db: PrismaClient, rows: SheetRow[], issues: IssueSink): Promise<PlannedRow[]>;
}

export class IssueSink {
  readonly list: ImportIssue[] = [];
  error(row: number, column: string | null, message: string) {
    this.list.push({ row, column, message, level: 'error' });
  }
  warn(row: number, column: string | null, message: string) {
    this.list.push({ row, column, message, level: 'warning' });
  }
  hasError(row: number) {
    return this.list.some((i) => i.row === row && i.level === 'error');
  }
}

/** 名寄せ用の正規化（全角半角・空白・大小文字の違いを無視） */
export function normalizeName(s: string): string {
  return s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

/** 法人格を外した名前（「似ている」判定用） */
export function coreName(s: string): string {
  return normalizeName(s).replace(/株式会社|有限会社|合同会社|合資会社|\(株\)|\(有\)|\(同\)/g, '');
}

export interface NamedRow {
  id: number;
  name: string;
}

/** 名前 → 行 の索引 */
export class NameIndex<T extends NamedRow = NamedRow> {
  private readonly byName = new Map<string, T>();
  constructor(rows: T[]) {
    for (const r of rows) if (!this.byName.has(normalizeName(r.name))) this.byName.set(normalizeName(r.name), r);
  }
  find(name: string): T | undefined {
    return this.byName.get(normalizeName(name));
  }
  /** 完全一致は無いが法人格を除くと一致する・片方を含む行 */
  similar(name: string): T | undefined {
    const c = coreName(name);
    if (c.length < 2) return undefined;
    for (const r of this.byName.values()) {
      const rc = coreName(r.name);
      if (rc.length >= 2 && (rc === c || rc.includes(c) || c.includes(rc))) return r;
    }
    return undefined;
  }
}

/** 顧客名を検証段階でチェックする（新規作成になる・似た顧客がある旨を警告） */
export function checkCustomerName(
  index: NameIndex,
  newNames: Set<string>,
  name: string,
  row: number,
  col: string,
  issues: IssueSink,
): void {
  if (index.find(name)) return;
  const key = normalizeName(name);
  if (newNames.has(key)) return;
  newNames.add(key);
  const sim = index.similar(name);
  if (sim) {
    issues.warn(row, col, `顧客名「${name}」は既存の「${sim.name}」と似ています。新しい顧客として登録します（統合は顧客画面で行ってください）。`);
  } else {
    issues.warn(row, col, `顧客「${name}」は未登録のため新規作成します。`);
  }
}

/**
 * 実行時の顧客の名寄せ。作成した顧客はトランザクション確定後に commit() で索引に入れる。
 */
export class CustomerResolver {
  private readonly pending = new Map<string, number>();
  constructor(private readonly index: Map<string, number>) {}

  static async load(db: Db): Promise<CustomerResolver> {
    const rows = await db.customer.findMany({ select: { id: true, name: true }, orderBy: { id: 'asc' } });
    const m = new Map<string, number>();
    for (const r of rows) if (!m.has(normalizeName(r.name))) m.set(normalizeName(r.name), r.id);
    return new CustomerResolver(m);
  }

  async resolve(tx: Tx, name: string, actorId: number): Promise<number> {
    const key = normalizeName(name);
    const known = this.index.get(key) ?? this.pending.get(key);
    if (known != null) return known;
    const created = await tx.customer.create({
      data: { customerCode: await nextNumber(tx, 'C'), name: name.trim(), createdBy: actorId, updatedBy: actorId },
    });
    this.pending.set(key, created.id);
    return created.id;
  }

  commit() {
    for (const [k, v] of this.pending) this.index.set(k, v);
    this.pending.clear();
  }

  rollback() {
    this.pending.clear();
  }
}

/** 案件取込で使う商品区分「その他」（無ければ作る） */
export async function otherProductTypeId(tx: Tx): Promise<number> {
  const pt = await tx.productType.upsert({
    where: { code: 'OTHER' },
    update: {},
    create: { code: 'OTHER', name: 'その他', sortOrder: 99 },
  });
  return pt.id;
}

/** 現行の「状況」→ cases.status */
export const CASE_STATUS_MAP: Record<string, string> = {
  受付: 'RECEIVED',
  受付済: 'RECEIVED',
  見積: 'QUOTING',
  見積中: 'QUOTING',
  見積済: 'QUOTING',
  受注: 'ORDERED',
  受注済: 'ORDERED',
  製造中: 'IN_PRODUCTION',
  制作中: 'IN_PRODUCTION',
  一部出荷: 'PARTIALLY_SHIPPED',
  分納中: 'PARTIALLY_SHIPPED',
  出荷済: 'SHIPPED',
  納品済: 'SHIPPED',
  請求済: 'INVOICED',
  完了: 'COMPLETED',
  失注: 'LOST',
  キャンセル: 'CANCELLED',
  取消: 'CANCELLED',
};

/** 現行の「区分」→ items.category */
export const ITEM_CATEGORY_MAP: Record<string, string> = {
  印刷: 'PRINT',
  用紙: 'PAPER',
  製版: 'PLATE',
  加工: 'PROCESSING',
  外注: 'OUTSOURCE',
  配送: 'SHIPPING',
};
