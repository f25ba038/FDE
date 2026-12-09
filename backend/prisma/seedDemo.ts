import { PrismaClient, type User } from '@prisma/client';
import { fileURLToPath } from 'node:url';
import { toBusinessDate } from '../src/lib/date.js';
import { answerInquiry, closeCase, createCase, createInquiry, type CaseInput } from '../src/services/caseService.js';
import { createInvoice, issueInvoice, sendInvoice } from '../src/services/invoiceService.js';
import { nextNumber } from '../src/services/numberingService.js';
import { createOrder } from '../src/services/orderService.js';
import { createAllocations, createPayment } from '../src/services/paymentService.js';
import { acceptQuote } from '../src/services/portalService.js';
import {
  createPreflightCheck,
  createProductionResult,
  createSplitAgreement,
  createWorkOrder,
} from '../src/services/productionService.js';
import { createQuote, sendQuote } from '../src/services/quoteService.js';
import { confirmShipment, createShipment } from '../src/services/shipmentService.js';

/**
 * デモ用のサンプルデータ（Render 公開・画面確認・/docs の試行用）。
 * seed.ts（マスタ・ユーザー）の後に実行する。案件は各状態を1件ずつ用意する。
 * 業務ルール・採番・仕訳の整合性を保つため、すべて既存のサービス関数を通して作る（直接 INSERT しない）。
 * 冪等：顧客参照番号が DEMO- で始まる案件が1件でもあれば何もしない。
 * 日付は実行日（業務日付）からの相対で決める（見積の有効期限切れ・支払期日がいつ見ても自然になるように）。
 */
export const DEMO_REF_PREFIX = 'DEMO-';

/** 作成する案件（顧客参照番号 → 期待する状態） */
export const DEMO_CASES = {
  'DEMO-01': 'RECEIVED', // 受付
  'DEMO-02': 'RECEIVED', // 納期確認中（回答待ちの納期確認あり）
  'DEMO-03': 'QUOTING', // 見積送付済
  'DEMO-04': 'ORDERED', // 受注確定（顧客ページで承諾 → 受注登録）
  'DEMO-05': 'IN_PRODUCTION', // 製造中
  'DEMO-06': 'PARTIALLY_SHIPPED', // 分納中（2回のうち1回出荷）
  'DEMO-07': 'SHIPPED', // 出荷済
  'DEMO-08': 'INVOICED', // 請求済
  'DEMO-09': 'COMPLETED', // 入金済（完了）
  'DEMO-10': 'LOST', // 失注
} as const;

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function seedDemo(prisma: PrismaClient, today: string = toBusinessDate()): Promise<{ created: boolean }> {
  const existing = await prisma.case.count({ where: { customerReference: { startsWith: DEMO_REF_PREFIX } } });
  if (existing > 0) return { created: false };

  const d = (offset: number) => addDays(today, offset);
  const user = (email: string): Promise<User> => prisma.user.findUniqueOrThrow({ where: { email } });
  const sales = await user('sales@example.com');
  const production = await user('production@example.com');
  const shipping = await user('shipping@example.com');
  const accounting = await user('accounting@example.com');
  const customerUser = await user('customer@example.com');

  // ---------- 顧客（seed の C00001 ＋ デモ用 2 社）。採番は numberingService ----------
  const sample = await prisma.customer.findUniqueOrThrow({ where: { customerCode: 'C00001' } });
  const demoCustomer = async (name: string, nameKana: string, contactName: string, email: string, addressName: string) => {
    const found = await prisma.customer.findFirst({ where: { name } });
    if (found) return found;
    return prisma.$transaction(async (tx) => {
      let customerCode = await nextNumber(tx, 'C');
      while (await tx.customer.findUnique({ where: { customerCode } })) customerCode = await nextNumber(tx, 'C');
      const c = await tx.customer.create({
        data: {
          customerCode,
          name,
          nameKana,
          contactName,
          email,
          billingMode: 'PER_SHIPMENT',
          salesUserId: sales.id,
          createdBy: sales.id,
          updatedBy: sales.id,
        },
      });
      await tx.deliveryAddress.create({ data: { customerId: c.id, name: addressName, isDefault: true } });
      return c;
    });
  };
  const midori = await demoCustomer('株式会社みどり出版', 'ミドリシュッパン', '編集部 緑川', 'info@midori-pub.example.com', '本社 編集部');
  const aozora = await demoCustomer('青空不動産株式会社', 'アオゾラフドウサン', '広報 青山', 'pr@aozora-re.example.com', '本店 広報課');

  const addressOf = async (customerId: number) =>
    (await prisma.deliveryAddress.findFirstOrThrow({ where: { customerId }, orderBy: [{ isDefault: 'desc' }, { id: 'asc' }] })).id;

  const types = new Map((await prisma.productType.findMany()).map((p) => [p.code, p.id]));
  const items = new Map((await prisma.item.findMany()).map((i) => [i.itemCode, i.id]));
  const item = (code: string) => items.get(code)!;
  const press = await prisma.equipment.findUniqueOrThrow({ where: { code: 'PRESS-01' } });
  const yamato = await prisma.carrier.findUnique({ where: { code: 'YAMATO' } });
  const checklist = await prisma.checklistItem.findMany({ where: { isActive: true } });

  // ---------- 部品（各段階をサービス関数で進める） ----------
  const newCase = async (ref: string, customerId: number, input: Partial<CaseInput> & { title: string; type: string; quantity: number; received: number; due: number }) => {
    const { type, received, due, ...rest } = input;
    const c = await createCase(
      prisma,
      {
        customerId,
        receivedDate: d(received),
        source: 'EMAIL',
        productTypeId: types.get(type)!,
        requestedDueDate: d(due),
        deliveryAddressId: await addressOf(customerId),
        paperItemId: item('PAP-001'),
        finishedSize: 'A4',
        printSpec: '4色/4色',
        customerReference: ref,
        ...rest,
      },
      sales,
    );
    return c.id as number;
  };

  const quoteAndSend = async (caseId: number, quantity: number, issued: number) => {
    const q = await createQuote(
      prisma,
      caseId,
      {
        issueDate: d(issued),
        lines: [
          { itemId: item('PRT-001'), quantity },
          { itemId: item('PAP-001'), quantity },
          { itemId: item('PLT-001'), quantity: 4 },
          { itemId: item('SHP-001'), quantity: 1 },
        ],
      },
      sales,
    );
    const sent = await sendQuote(prisma, q.id, q.version, sales);
    return { id: sent.id as number, version: sent.version as number };
  };

  const order = async (caseId: number, customerId: number, quantity: number, ordered: number, due: number) => {
    const q = await quoteAndSend(caseId, quantity, ordered - 3);
    const o = await createOrder(
      prisma,
      {
        quoteId: q.id,
        quoteVersion: q.version,
        orderDate: d(ordered),
        orderChannel: 'EMAIL',
        confirmedDueDate: d(due),
        deliveryAddressId: await addressOf(customerId),
        dataFileName: `入稿データ_${caseId}.pdf`,
      },
      sales,
    );
    return o.id as number;
  };

  /** 入稿確認 OK → 作業指示（製造中へ）→ 実績（good 部） */
  const produce = async (orderId: number, quantity: number, issued: number, good: number) => {
    await createPreflightCheck(
      prisma,
      orderId,
      {
        dataFileName: `入稿データ_${orderId}.pdf`,
        results: checklist.map((c) => ({ checklistItemId: c.id, result: 'OK' as const })),
      },
      production,
    );
    const w = await createWorkOrder(
      prisma,
      orderId,
      { kind: 'NORMAL', issueDate: d(issued), instructedQuantity: quantity, productionUserId: production.id, handoverDate: d(issued + 5) },
      production,
    );
    if (good > 0) {
      await createProductionResult(prisma, w.id, { goodQuantity: good, defectQuantity: Math.ceil(good / 200) }, production);
    }
  };

  const ship = async (orderId: number, customerId: number, quantity: number, shipped: number, confirm: boolean, nextScheduled?: number) => {
    const s = await createShipment(
      prisma,
      {
        orderId,
        shipmentDate: d(shipped),
        quantity,
        deliveryAddressId: await addressOf(customerId),
        carrierId: yamato?.id ?? null,
        nextScheduledDate: nextScheduled !== undefined ? d(nextScheduled) : null,
      },
      shipping,
    );
    if (confirm) await confirmShipment(prisma, s.id, { version: s.version, trackingNo: `4000-0000-${String(orderId).padStart(4, '0')}` }, shipping);
  };

  const invoice = async (caseId: number, customerId: number, issued: number) => {
    const sales_ = await prisma.sale.findMany({ where: { caseId, status: 'ACTIVE' }, select: { id: true } });
    const inv = await createInvoice(
      prisma,
      { billingType: 'PER_SHIPMENT', customerId, issueDate: d(issued), saleIds: sales_.map((s) => s.id) },
      accounting,
    );
    const issuedInv = await issueInvoice(prisma, inv.id, inv.version, accounting);
    const sent = await sendInvoice(prisma, issuedInv.id, issuedInv.version, accounting);
    return { id: sent.id as number, totalAmount: sent.totalAmount as number };
  };

  // ---------- 1. 受付 ----------
  await newCase('DEMO-01', aozora.id, { title: '分譲マンション チラシ（春の内覧会）', type: 'FLYER', quantity: 5000, received: 0, due: 30, source: 'PHONE' });

  // ---------- 2. 納期確認中 ----------
  const c2 = await newCase('DEMO-02', midori.id, { title: '新刊案内パンフレット', type: 'PAMPHLET', quantity: 2000, received: -1, due: 21 });
  await createInquiry(prisma, c2, { requestedDueDate: d(21), message: '3週間後の納品は可能でしょうか' }, sales);

  // ---------- 3. 見積送付済（納期確認 → 回答・仮押さえ → 見積送付） ----------
  const c3 = await newCase('DEMO-03', sample.id, { title: '会社案内パンフレット（改訂版）', type: 'PAMPHLET', quantity: 1000, received: -5, due: 25 });
  const inq = await createInquiry(prisma, c3, { requestedDueDate: d(25), message: '希望納期で対応できますか' }, sales);
  const start = new Date(`${d(18)}T00:00:00.000Z`);
  await answerInquiry(
    prisma,
    inq.id,
    {
      answer: 'AVAILABLE',
      answeredDueDate: d(25),
      reservations: [
        { equipmentId: press.id, processType: 'PRINT', plannedStart: start, plannedEnd: new Date(start.getTime() + 4 * 3600_000) },
      ],
    },
    production,
  );
  await quoteAndSend(c3, 1000, -3);

  // ---------- 4. 受注確定（顧客ページで承諾 → 営業が受注登録） ----------
  const c4 = await newCase('DEMO-04', sample.id, { title: '展示会用ポスター B2', type: 'POSTER', quantity: 300, received: -8, due: 20, finishedSize: 'B2' });
  const q4 = await quoteAndSend(c4, 300, -6);
  await acceptQuote(prisma, { id: customerUser.id, customerId: customerUser.customerId! }, q4.id, { customerPoNo: 'PO-2026-001', message: 'この内容で発注します' });
  const q4now = await prisma.quote.findUniqueOrThrow({ where: { id: q4.id } });
  await createOrder(
    prisma,
    {
      quoteId: q4.id,
      quoteVersion: q4now.version,
      orderDate: d(-2),
      orderChannel: 'PORTAL',
      customerPoNo: 'PO-2026-001',
      confirmedDueDate: d(20),
      deliveryAddressId: await addressOf(sample.id),
    },
    sales,
  );

  // ---------- 5. 製造中 ----------
  const c5 = await newCase('DEMO-05', midori.id, { title: '文庫フェア 冊子', type: 'BOOKLET', quantity: 3000, received: -20, due: 10, pageCount: 32 });
  const o5 = await order(c5, midori.id, 3000, -14, 10);
  await produce(o5, 3000, -3, 1200);

  // ---------- 6. 分納中（2回のうち1回出荷） ----------
  const c6 = await newCase('DEMO-06', aozora.id, { title: '物件紹介パンフレット', type: 'PAMPHLET', quantity: 4000, received: -30, due: 5 });
  const o6 = await order(c6, aozora.id, 4000, -25, 5);
  await produce(o6, 4000, -12, 4000);
  await createSplitAgreement(prisma, o6, { firstQuantity: 1500, remainingDueDate: d(5), note: '内覧会分を先に納品' }, sales);
  await ship(o6, aozora.id, 1500, -4, true, 5);
  await ship(o6, aozora.id, 2500, 5, false);

  // ---------- 7. 出荷済 ----------
  const c7 = await newCase('DEMO-07', sample.id, { title: '名刺（営業部 10名分）', type: 'BUSINESS_CARD', quantity: 1000, received: -21, due: -3, finishedSize: '91×55' });
  const o7 = await order(c7, sample.id, 1000, -18, -3);
  await produce(o7, 1000, -8, 1000);
  await ship(o7, sample.id, 1000, -3, true);

  // ---------- 8. 請求済（入金待ち） ----------
  const c8 = await newCase('DEMO-08', midori.id, { title: '書店向けポスター', type: 'POSTER', quantity: 500, received: -45, due: -20, finishedSize: 'B2' });
  const o8 = await order(c8, midori.id, 500, -40, -20);
  await produce(o8, 500, -28, 500);
  await ship(o8, midori.id, 500, -20, true);
  await invoice(c8, midori.id, -19);

  // ---------- 9. 入金済（完了） ----------
  const c9 = await newCase('DEMO-09', aozora.id, { title: '封筒（長3・社名入り）', type: 'ENVELOPE', quantity: 2000, received: -70, due: -45, finishedSize: '長3' });
  const o9 = await order(c9, aozora.id, 2000, -65, -45);
  await produce(o9, 2000, -55, 2000);
  await ship(o9, aozora.id, 2000, -45, true);
  const inv9 = await invoice(c9, aozora.id, -44);
  const fee = 440;
  const p9 = await createPayment(
    prisma,
    { customerId: aozora.id, receivedDate: d(-10), amount: inv9.totalAmount - fee, feeAmount: fee, method: 'BANK_TRANSFER', payerName: 'アオゾラフドウサン（カ' },
    accounting,
  );
  await createAllocations(prisma, p9.id, [{ invoiceId: inv9.id, amount: inv9.totalAmount }], accounting);

  // ---------- 10. 失注 ----------
  const c10 = await newCase('DEMO-10', sample.id, { title: '周年記念誌', type: 'BOOKLET', quantity: 800, received: -15, due: 30, pageCount: 64 });
  await quoteAndSend(c10, 800, -12);
  const c10now = await prisma.case.findUniqueOrThrow({ where: { id: c10 } });
  await closeCase(prisma, c10, 'LOST', { version: c10now.version, reason: '価格で他社に決定' }, sales);

  return { created: true };
}

// `tsx prisma/seedDemo.ts` で直接実行されたとき
const entry = process.argv[1]?.replace(/\\/g, '/') ?? '';
if (entry.endsWith('prisma/seedDemo.ts') && fileURLToPath(import.meta.url).replace(/\\/g, '/').endsWith(entry.split('/').slice(-2).join('/'))) {
  const prisma = new PrismaClient();
  seedDemo(prisma)
    .then((r) => console.log(r.created ? 'seedDemo: done' : 'seedDemo: skipped (demo data already exists)'))
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
