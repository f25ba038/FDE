/**
 * 受付台帳.xlsx → cases（04_データベース設計 §5.1）
 */
import { cellDate, cellInt, cellText } from '../lib/xlsx.js';
import {
  CASE_STATUS_MAP,
  checkCustomerName,
  NameIndex,
  otherProductTypeId,
  type Db,
  type Importer,
  type IssueSink,
  type PlannedRow,
} from './common.js';

export async function loadLookups(db: Db) {
  const [customers, users, papers] = await Promise.all([
    db.customer.findMany({ select: { id: true, name: true } }),
    db.user.findMany({ where: { role: { not: 'CUSTOMER' } }, select: { id: true, name: true } }),
    db.item.findMany({ where: { category: 'PAPER' }, select: { id: true, name: true } }),
  ]);
  return { customers: new NameIndex(customers), users: new NameIndex(users), papers: new NameIndex(papers) };
}

/** 日付の必須／任意チェック */
export function dateOf(
  v: ReturnType<typeof cellDate>,
  raw: string | null,
  row: number,
  col: string,
  label: string,
  issues: IssueSink,
  required: boolean,
): string | null {
  if (v === undefined) {
    issues.error(row, col, `${label}が日付ではありません（「${raw}」）。`);
    return null;
  }
  if (v === null && required) issues.error(row, col, `${label}が空です。`);
  return v;
}

/** 数量の必須チェック */
export function quantityOf(v: number | null | undefined, raw: string | null, row: number, col: string, label: string, issues: IssueSink) {
  if (v === null) issues.error(row, col, `${label}が空です。`);
  else if (v === undefined) issues.error(row, col, `${label}が数値ではありません（「${raw}」）。`);
  else if (v <= 0) issues.error(row, col, `${label}は 1 以上にしてください。`);
  return v ?? null;
}

export const receptionsImporter: Importer = {
  headers: {
    A: '受付番号',
    B: '受付日',
    C: '顧客名',
    D: '営業担当',
    E: '商品名',
    F: '部数',
    G: '用紙',
    H: '希望納期',
    I: '回答納期',
    J: '状況',
    K: '備考',
  },

  async validate(db, rows, issues) {
    const lk = await loadLookups(db);
    const newCustomers = new Set<string>();
    const seen = new Set<string>();
    const plans: PlannedRow[] = [];
    for (const r of rows) {
      const caseNo = cellText(r.get('A'));
      const receivedDate = dateOf(cellDate(r.get('B')), cellText(r.get('B')), r.row, 'B', '受付日', issues, true);
      const customerName = cellText(r.get('C'));
      const salesName = cellText(r.get('D'));
      const title = cellText(r.get('E'));
      const quantity = quantityOf(cellInt(r.get('F')), cellText(r.get('F')), r.row, 'F', '部数', issues);
      const paperName = cellText(r.get('G'));
      const requestedDueDate = dateOf(cellDate(r.get('H')), cellText(r.get('H')), r.row, 'H', '希望納期', issues, true);
      const answeredDueDate = dateOf(cellDate(r.get('I')), cellText(r.get('I')), r.row, 'I', '回答納期', issues, false);
      const statusText = cellText(r.get('J'));
      const note = cellText(r.get('K'));

      if (!caseNo) issues.error(r.row, 'A', '受付番号が空です。');
      else if (seen.has(caseNo)) issues.error(r.row, 'A', `受付番号「${caseNo}」がファイル内で重複しています。`);
      else if (await db.case.findUnique({ where: { caseNo }, select: { id: true } })) {
        issues.error(r.row, 'A', `受付番号「${caseNo}」は既に登録されています。`);
      }
      if (caseNo) seen.add(caseNo);
      if (!customerName) issues.error(r.row, 'C', '顧客名が空です。');
      if (!title) issues.error(r.row, 'E', '商品名が空です。');

      let salesUserId: number | null = null;
      if (salesName) {
        salesUserId = lk.users.find(salesName)?.id ?? null;
        if (salesUserId == null) issues.warn(r.row, 'D', `営業担当「${salesName}」がユーザーに見つかりません。担当なしで取り込みます。`);
      }
      let paperItemId: number | null = null;
      let specNote: string | null = null;
      if (paperName) {
        paperItemId = lk.papers.find(paperName)?.id ?? null;
        if (paperItemId == null) {
          specNote = `用紙: ${paperName}`;
          issues.warn(r.row, 'G', `用紙「${paperName}」が品目にありません。仕様メモに文字のまま残します。`);
        }
      }
      let status = 'RECEIVED';
      if (statusText) {
        const mapped = CASE_STATUS_MAP[statusText];
        if (mapped) status = mapped;
        else issues.warn(r.row, 'J', `状況「${statusText}」は変換表にありません。RECEIVED として取り込みます。`);
      }
      if (issues.hasError(r.row)) continue;
      checkCustomerName(lk.customers, newCustomers, customerName!, r.row, 'C', issues);

      plans.push({
        row: r.row,
        async execute(tx, ctx) {
          const customerId = await ctx.customerId(tx, customerName!);
          await tx.case.create({
            data: {
              caseNo: caseNo!,
              status,
              customerId,
              receivedDate: receivedDate!,
              source: 'OTHER',
              title: title!,
              productTypeId: await otherProductTypeId(tx),
              quantity: quantity!,
              paperItemId,
              specNote,
              requestedDueDate: requestedDueDate!,
              answeredDueDate,
              salesUserId,
              note,
              createdBy: ctx.actorId,
              updatedBy: ctx.actorId,
            },
          });
        },
      });
    }
    return plans;
  },
};
