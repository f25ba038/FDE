/**
 * 受注台帳.xlsx → orders（＋ 無ければ cases、移行用の見積1版、納品先）（04_データベース設計 §5.4）
 * 【仮定】移行用の見積は quote_no = MIG-<受注番号>・金額0円・備考に元の見積番号。受注金額も 0 円。
 */
import { cellDate, cellInt, cellText } from '../lib/xlsx.js';
import { checkCustomerName, normalizeName, otherProductTypeId, type Importer, type PlannedRow, type Tx } from './common.js';
import { dateOf, loadLookups, quantityOf } from './receptions.js';

/** 顧客の納品先を名前で探し、無ければ作る */
export async function deliveryAddressId(tx: Tx, customerId: number, name: string | null): Promise<number> {
  const list = await tx.deliveryAddress.findMany({ where: { customerId }, orderBy: { id: 'asc' } });
  if (name) {
    const hit = list.find((a) => normalizeName(a.name) === normalizeName(name));
    if (hit) return hit.id;
  } else {
    const def = list.find((a) => a.isDefault) ?? list[0];
    if (def) return def.id;
  }
  const customer = await tx.customer.findUniqueOrThrow({ where: { id: customerId } });
  const created = await tx.deliveryAddress.create({
    data: {
      customerId,
      name: name ?? customer.name,
      postalCode: name ? null : customer.postalCode,
      address: name ? null : customer.address,
      phone: name ? null : customer.phone,
      isDefault: list.length === 0,
    },
  });
  return created.id;
}

export const ordersImporter: Importer = {
  headers: {
    A: '受注番号',
    B: '受付番号',
    C: '見積番号',
    D: '受注日',
    E: '顧客名',
    F: '営業担当',
    G: '商品名',
    H: '部数',
    I: '用紙',
    J: '仕様',
    K: '確定納期',
    L: '入稿データ名',
    M: '納品先',
    N: '備考',
  },

  async validate(db, rows, issues) {
    const lk = await loadLookups(db);
    const newCustomers = new Set<string>();
    const seenOrders = new Set<string>();
    const seenCases = new Set<string>();
    const plans: PlannedRow[] = [];
    for (const r of rows) {
      const orderNo = cellText(r.get('A'));
      const caseNo = cellText(r.get('B'));
      const quoteNoRaw = cellText(r.get('C'));
      const orderDate = dateOf(cellDate(r.get('D')), cellText(r.get('D')), r.row, 'D', '受注日', issues, true);
      const customerName = cellText(r.get('E'));
      const salesName = cellText(r.get('F'));
      const title = cellText(r.get('G'));
      const quantity = quantityOf(cellInt(r.get('H')), cellText(r.get('H')), r.row, 'H', '部数', issues);
      const paperName = cellText(r.get('I'));
      const spec = cellText(r.get('J'));
      const confirmedDueDate = dateOf(cellDate(r.get('K')), cellText(r.get('K')), r.row, 'K', '確定納期', issues, true);
      const dataFileName = cellText(r.get('L'));
      const addressName = cellText(r.get('M'));
      const note = cellText(r.get('N'));

      if (!orderNo) issues.error(r.row, 'A', '受注番号が空です。');
      else if (seenOrders.has(orderNo)) issues.error(r.row, 'A', `受注番号「${orderNo}」がファイル内で重複しています。`);
      else if (await db.order.findUnique({ where: { orderNo }, select: { id: true } })) {
        issues.error(r.row, 'A', `受注番号「${orderNo}」は既に登録されています。`);
      }
      if (orderNo) seenOrders.add(orderNo);
      if (orderNo && (await db.quote.findFirst({ where: { quoteNo: `MIG-${orderNo}` }, select: { id: true } }))) {
        issues.error(r.row, 'A', `移行用の見積番号「MIG-${orderNo}」は既に使われています。`);
      }

      if (!caseNo) issues.error(r.row, 'B', '受付番号が空です。');
      else if (seenCases.has(caseNo)) issues.error(r.row, 'B', `受付番号「${caseNo}」の受注がファイル内で重複しています。`);
      if (caseNo) seenCases.add(caseNo);
      const existingCase = caseNo
        ? await db.case.findUnique({ where: { caseNo }, include: { order: { select: { id: true } }, customer: true } })
        : null;
      if (existingCase?.order) issues.error(r.row, 'B', `受付番号「${caseNo}」には既に受注があります。`);

      if (!customerName) issues.error(r.row, 'E', '顧客名が空です。');
      if (existingCase && customerName && normalizeName(existingCase.customer.name) !== normalizeName(customerName)) {
        issues.warn(r.row, 'E', `顧客名「${customerName}」が案件の顧客「${existingCase.customer.name}」と違います。案件の顧客で取り込みます。`);
      }
      if (!existingCase && !title) issues.error(r.row, 'G', '商品名が空です（案件を新規作成するため必要です）。');

      let salesUserId: number | null = null;
      if (salesName) {
        salesUserId = lk.users.find(salesName)?.id ?? null;
        if (salesUserId == null) issues.warn(r.row, 'F', `営業担当「${salesName}」がユーザーに見つかりません。担当なしで取り込みます。`);
      }
      let paperItemId: number | null = null;
      let paperNote: string | null = null;
      if (paperName) {
        paperItemId = lk.papers.find(paperName)?.id ?? null;
        if (paperItemId == null) {
          paperNote = `用紙: ${paperName}`;
          issues.warn(r.row, 'I', `用紙「${paperName}」が品目にありません。仕様メモに文字のまま残します。`);
        }
      }
      if (issues.hasError(r.row)) continue;
      if (!existingCase) {
        checkCustomerName(lk.customers, newCustomers, customerName!, r.row, 'E', issues);
        issues.warn(r.row, 'B', `受付番号「${caseNo}」の案件が無いため、案件を新規作成します。`);
      }

      plans.push({
        row: r.row,
        async execute(tx, ctx) {
          let caseId: number;
          let customerId: number;
          const cur = await tx.case.findUnique({ where: { caseNo: caseNo! } });
          if (cur) {
            caseId = cur.id;
            customerId = cur.customerId;
          } else {
            customerId = await ctx.customerId(tx, customerName!);
            const created = await tx.case.create({
              data: {
                caseNo: caseNo!,
                status: 'ORDERED',
                customerId,
                receivedDate: orderDate!,
                source: 'OTHER',
                title: title!,
                productTypeId: await otherProductTypeId(tx),
                quantity: quantity!,
                paperItemId,
                printSpec: spec,
                specNote: paperNote,
                requestedDueDate: confirmedDueDate!,
                salesUserId,
                createdBy: ctx.actorId,
                updatedBy: ctx.actorId,
              },
            });
            caseId = created.id;
          }
          const addrId = await deliveryAddressId(tx, customerId, addressName);
          const customer = await tx.customer.findUniqueOrThrow({ where: { id: customerId } });
          const quote = await tx.quote.create({
            data: {
              caseId,
              quoteNo: `MIG-${orderNo}`,
              revision: 1,
              status: 'ORDERED',
              issueDate: orderDate!,
              validUntil: orderDate!,
              answeredDueDate: confirmedDueDate!,
              customerName: customer.name,
              subtotal: 0,
              taxableAmount: 0,
              taxRate: 10,
              taxAmount: 0,
              totalAmount: 0,
              issuedBy: ctx.actorId,
              note: `データ移行用${quoteNoRaw ? `（元の見積番号: ${quoteNoRaw}）` : ''}`,
            },
          });
          await tx.order.create({
            data: {
              orderNo: orderNo!,
              caseId,
              quoteId: quote.id,
              orderDate: orderDate!,
              orderChannel: 'OTHER',
              quantity: quantity!,
              confirmedDueDate: confirmedDueDate!,
              dataFileName,
              deliveryAddressId: addrId,
              taxableAmount: 0,
              taxRate: 10,
              taxAmount: 0,
              totalAmount: 0,
              note,
              createdBy: ctx.actorId,
              updatedBy: ctx.actorId,
            },
          });
          await tx.case.update({
            where: { id: caseId },
            data: {
              confirmedDueDate: confirmedDueDate!,
              deliveryAddressId: addrId,
              ...(cur && ['RECEIVED', 'QUOTING'].includes(cur.status) ? { status: 'ORDERED' } : {}),
              ...(cur && !cur.printSpec && spec ? { printSpec: spec } : {}),
              ...(cur && cur.salesUserId == null && salesUserId != null ? { salesUserId } : {}),
              version: { increment: 1 },
              updatedBy: ctx.actorId,
            },
          });
        },
      });
    }
    return plans;
  },
};
