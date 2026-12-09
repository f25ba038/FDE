import { readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DELIVERY_NOTE_TEMPLATE_DIR } from '../../src/documents/excel/deliveryNote.js';
import { loadWorkbook, stripXPrefixFromXml } from '../../src/lib/xlsx.js';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

const TEMPLATE_DIR = fileURLToPath(new URL('../../../資料/現行業務/各エクセルテンプレート/', import.meta.url));

let t: TestContext;
let admin: string;
let sales: string;

type Cell = string | number | Date | null;

/** 資料のテンプレート（x: プレフィックス付き）に行を足した xlsx を作る */
async function fromTemplate(file: string, rows: Cell[][]): Promise<Buffer> {
  const wb = await loadWorkbook(readFileSync(resolve(TEMPLATE_DIR, file)));
  const ws = wb.worksheets[0]!;
  rows.forEach((r, i) => {
    const row = ws.getRow(i + 2);
    r.forEach((v, j) => {
      row.getCell(j + 1).value = v;
    });
    row.commit();
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** テスト内で ExcelJS で xlsx を作る */
async function makeXlsx(header: string[], rows: Cell[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1');
  ws.addRow(header);
  for (const r of rows) ws.addRow(r);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function multipart(fields: Record<string, string>, file: { field: string; name: string; content: Buffer }) {
  const boundary = '----printlinkImportBoundary';
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`,
    ),
    file.content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function postImport(cookie: string, importType: string, fileName: string, content: Buffer, dryRun: boolean) {
  const { payload, headers } = multipart({ importType, dryRun: String(dryRun) }, { field: 'file', name: fileName, content });
  return t.call(cookie, { method: 'POST', url: '/api/v1/imports', payload, headers });
}

beforeAll(async () => {
  t = await createTestApp();
  admin = await t.login('admin@example.com');
  sales = await t.login('sales@example.com');
}, 60_000);

afterAll(() => t.close());

describe('xlsx の x: プレフィックス除去', () => {
  it('現行テンプレートを ExcelJS で読める', async () => {
    const raw = readFileSync(resolve(TEMPLATE_DIR, '受付台帳.xlsx'));
    const zip = await JSZip.loadAsync(raw);
    expect(await zip.file('xl/worksheets/sheet1.xml')!.async('string')).toContain('<x:worksheet');
    const wb = await loadWorkbook(raw);
    expect(wb.worksheets[0]!.getCell('A1').value).toBe('受付番号');
    expect(wb.worksheets[0]!.getCell('K1').value).toBe('備考');
  });

  it('既定の名前空間があるときは xmlns:x を消すだけ', () => {
    expect(stripXPrefixFromXml('<x:a xmlns:x="urn:m"><x:b/></x:a>')).toBe('<a xmlns="urn:m"><b/></a>');
    expect(stripXPrefixFromXml('<x:a xmlns="urn:m" xmlns:x="urn:m"><x:b/></x:a>')).toBe('<a xmlns="urn:m"><b/></a>');
    expect(stripXPrefixFromXml('<a><b/></a>')).toBe('<a><b/></a>');
  });
});

describe('既存 Excel の取込 /imports', () => {
  it('単価表: dryRun は検証のみ、実行で品目と単価が入る。エラー行は取り込まない', async () => {
    const xlsx = await fromTemplate('単価表.xlsx', [
      ['IMP-001', '用紙', 'マット紙 110kg', 'A4', '枚', 5, new Date(Date.UTC(2026, 0, 1)), '移行'],
      ['IMP-002', '謎区分', '特殊加工', null, '式', '1,200', '2026/02/01', null],
      ['IMP-003', '印刷', '不正な単価', null, '枚', '三千', '2026-01-01', null],
    ]);
    const dry = await postImport(admin, 'ITEMS', '単価表.xlsx', xlsx, true);
    expect(dry.statusCode, dry.body).toBe(201);
    expect(dry.json()).toMatchObject({ importType: 'ITEMS', status: 'VALIDATED', totalRows: 3, successRows: 2, errorRows: 1 });
    expect(dry.json().errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 3, column: 'B' }),
        expect.objectContaining({ row: 4, column: 'F', message: expect.stringContaining('三千') }),
      ]),
    );
    expect(await t.prisma.item.findUnique({ where: { itemCode: 'IMP-001' } })).toBeNull();

    const run = await postImport(admin, 'ITEMS', '単価表.xlsx', xlsx, false);
    expect(run.statusCode, run.body).toBe(201);
    expect(run.json()).toMatchObject({ status: 'IMPORTED', successRows: 2, errorRows: 1, importedByName: '管理 一郎' });
    const item = await t.prisma.item.findUniqueOrThrow({ where: { itemCode: 'IMP-001' }, include: { prices: true } });
    expect(item).toMatchObject({ category: 'PAPER', name: 'マット紙 110kg', unit: '枚', note: '移行' });
    expect(item.prices).toEqual([expect.objectContaining({ effectiveFrom: '2026-01-01', unitPrice: 5 })]);
    const item2 = await t.prisma.item.findUniqueOrThrow({ where: { itemCode: 'IMP-002' }, include: { prices: true } });
    expect(item2.category).toBe('OTHER');
    expect(item2.prices[0]).toMatchObject({ effectiveFrom: '2026-02-01', unitPrice: 1200 });
    expect(await t.prisma.item.findUnique({ where: { itemCode: 'IMP-003' } })).toBeNull();
  });

  it('受付台帳 → 受注台帳 → 出荷台帳 の順に取り込める（顧客の名寄せ・新規採番）', async () => {
    const receptions = await fromTemplate('受付台帳.xlsx', [
      ['OLD-R-001', '2026/11/01', '株式会社サンプル商事', '営業 太郎', '会社案内', 1000, 'コート紙 90kg', '2026/11/20', '2026/11/18', '受注', 'メモ'],
      ['OLD-R-002', '2026/11/02', '移行 新規商店', '不明 さん', 'チラシ', '2,000', '上質紙', '2026/11/25', null, '保留', null],
      ['OLD-R-003', '2026/11/03', '移行 新規商店', null, '名刺', '三千', null, '2026/11/30', null, '受付', null],
    ]);
    const dry = await postImport(admin, 'RECEPTIONS', '受付台帳.xlsx', receptions, true);
    expect(dry.json()).toMatchObject({ status: 'VALIDATED', totalRows: 3, successRows: 2, errorRows: 1 });
    const msgs = dry.json().errors.map((e: { message: string }) => e.message).join('\n');
    expect(msgs).toContain('状況「保留」は変換表にありません');
    expect(msgs).toContain('営業担当「不明 さん」');
    expect(msgs).toContain('部数が数値ではありません（「三千」）');
    expect(msgs).toContain('顧客「移行 新規商店」は未登録のため新規作成します');

    const run = await postImport(admin, 'RECEPTIONS', '受付台帳.xlsx', receptions, false);
    expect(run.json()).toMatchObject({ status: 'IMPORTED', successRows: 2, errorRows: 1 });
    const c1 = await t.prisma.case.findUniqueOrThrow({ where: { caseNo: 'OLD-R-001' }, include: { customer: true, productType: true } });
    expect(c1).toMatchObject({ status: 'ORDERED', receivedDate: '2026-11-01', answeredDueDate: '2026-11-18', quantity: 1000, note: 'メモ' });
    expect(c1.customer.customerCode).toBe('C00001');
    expect(c1.productType.name).toBe('その他');
    expect(c1.paperItemId).not.toBeNull();
    const c2 = await t.prisma.case.findUniqueOrThrow({ where: { caseNo: 'OLD-R-002' }, include: { customer: true } });
    expect(c2).toMatchObject({ status: 'RECEIVED', salesUserId: null, quantity: 2000, specNote: '用紙: 上質紙' });
    expect(c2.customer.name).toBe('移行 新規商店');
    expect(c2.customer.customerCode).toMatch(/^C\d+$/);
    expect(c2.customer.customerCode).not.toBe('C00001');

    // 同じファイルをもう一度 → 受付番号の重複
    const again = await postImport(admin, 'RECEPTIONS', '受付台帳.xlsx', receptions, true);
    expect(again.json().errors.some((e: { message: string }) => e.message.includes('既に登録されています'))).toBe(true);

    const orders = await fromTemplate('受注台帳.xlsx', [
      ['OLD-O-001', 'OLD-R-001', 'OLD-Q-9', '2026/11/05', '株式会社サンプル商事', '営業 太郎', '会社案内', 1000, null, '4/4', '2026/11/18', 'data.pdf', '本社', null],
      ['OLD-O-002', 'OLD-R-NEW', null, '2026/11/06', '移行 新規商店', null, 'ポスター', 50, null, null, '2026/11/28', null, null, '新規案件'],
      ['OLD-O-003', 'OLD-R-NONE', null, null, '移行 新規商店', null, null, 10, null, null, '2026/11/28', null, null, null],
    ]);
    const ord = await postImport(admin, 'ORDERS', '受注台帳.xlsx', orders, false);
    expect(ord.statusCode, ord.body).toBe(201);
    expect(ord.json()).toMatchObject({ status: 'IMPORTED', totalRows: 3, successRows: 2, errorRows: 1 });
    const o1 = await t.prisma.order.findUniqueOrThrow({ where: { orderNo: 'OLD-O-001' }, include: { quote: true, deliveryAddress: true, case: true } });
    expect(o1).toMatchObject({ caseId: c1.id, orderDate: '2026-11-05', confirmedDueDate: '2026-11-18', dataFileName: 'data.pdf', totalAmount: 0 });
    expect(o1.quote).toMatchObject({ quoteNo: 'MIG-OLD-O-001', status: 'ORDERED', totalAmount: 0 });
    expect(o1.quote.note).toContain('OLD-Q-9');
    expect(o1.deliveryAddress.name).toBe('本社');
    expect(o1.case.confirmedDueDate).toBe('2026-11-18');
    const o2 = await t.prisma.order.findUniqueOrThrow({ where: { orderNo: 'OLD-O-002' }, include: { case: { include: { customer: true } } } });
    expect(o2.case).toMatchObject({ caseNo: 'OLD-R-NEW', status: 'ORDERED', title: 'ポスター' });
    expect(o2.case.customerId).toBe(c2.customerId); // 名寄せされる

    const shipments = await fromTemplate('出荷台帳.xlsx', [
      ['OLD-S-001', 'OLD-O-001', '2026/11/17', '株式会社サンプル商事', '本社', '会社案内', 1, 600, 'ヤマト運輸', '1234-5678', null],
      ['OLD-S-002', 'OLD-O-001', '2026/11/18', '別の会社', null, '会社案内', null, 400, '謎の運送', null, '残り'],
      ['OLD-S-003', 'OLD-O-999', '2026/11/18', null, null, null, 1, 10, null, null, null],
    ]);
    const shp = await postImport(admin, 'SHIPMENTS', '出荷台帳.xlsx', shipments, false);
    expect(shp.json()).toMatchObject({ status: 'IMPORTED', totalRows: 3, successRows: 2, errorRows: 1 });
    const errs = shp.json().errors.map((e: { message: string }) => e.message).join('\n');
    expect(errs).toContain('受注番号「OLD-O-999」の受注がありません');
    expect(errs).toContain('顧客名「別の会社」');
    expect(errs).toContain('配送業者「謎の運送」');
    const s1 = await t.prisma.shipment.findUniqueOrThrow({ where: { shipmentNo: 'OLD-S-001' }, include: { carrier: true } });
    expect(s1).toMatchObject({ status: 'SHIPPED', splitNo: 1, quantity: 600, trackingNo: '1234-5678', deliveryAddressId: o1.deliveryAddressId });
    expect(s1.carrier?.code).toBe('YAMATO');
    const s2 = await t.prisma.shipment.findUniqueOrThrow({ where: { shipmentNo: 'OLD-S-002' } });
    expect(s2).toMatchObject({ splitNo: 2, carrierId: null, note: '残り' });
  });

  it('台帳の顧客名から顧客を作る（既存は何もしない）', async () => {
    const xlsx = await makeXlsx(['番号', '顧客名'], [['1', '台帳 だけの会社'], ['2', '株式会社サンプル商事'], ['3', '台帳だけの会社'], ['4', null]]);
    const res = await postImport(admin, 'CUSTOMERS_FROM_LEDGERS', 'ledger.xlsx', xlsx, false);
    expect(res.json()).toMatchObject({ status: 'IMPORTED', totalRows: 4, successRows: 3, errorRows: 1 }); // 顧客名が空の行はエラー
    expect(await t.prisma.customer.count({ where: { name: '台帳 だけの会社' } })).toBe(1);
    expect(await t.prisma.customer.count({ where: { name: '台帳だけの会社' } })).toBe(0);
  });

  it('見出しが違うファイルは FAILED、xlsx 以外・種類なしは 400、管理者以外は 403。履歴を一覧・取得できる', async () => {
    const wrong = await makeXlsx(['品目名', '区分'], [['a', 'b']]);
    const res = await postImport(admin, 'ITEMS', 'wrong.xlsx', wrong, false);
    expect(res.json()).toMatchObject({ status: 'FAILED', totalRows: 1, successRows: 0, errorRows: 1 });
    expect(res.json().errors[0]).toMatchObject({ row: 1, column: 'A' });

    expect((await postImport(admin, 'ITEMS', 'a.csv', Buffer.from('a,b'), true)).statusCode).toBe(400);
    expect((await postImport(admin, 'NOPE', 'a.xlsx', wrong, true)).statusCode).toBe(400);
    expect((await postImport(admin, 'ITEMS', 'broken.xlsx', Buffer.from('not a zip'), true)).statusCode).toBe(400);
    expect((await postImport(sales, 'ITEMS', 'wrong.xlsx', wrong, true)).statusCode).toBe(403);

    // JSON（base64）でも受ける
    const json = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/imports',
      payload: { importType: 'ITEMS', fileName: 'wrong.xlsx', contentBase64: wrong.toString('base64') },
    });
    expect(json.statusCode, json.body).toBe(201);
    expect(json.json().status).toBe('FAILED');

    const list = await t.call(admin, { method: 'GET', url: '/api/v1/imports' });
    expect(list.statusCode).toBe(200);
    expect(list.json().items[0].id).toBe(json.json().id);
    const one = await t.call(admin, { method: 'GET', url: `/api/v1/imports/${res.json().id}` });
    expect(one.json()).toMatchObject({ id: res.json().id, fileName: 'wrong.xlsx', importedByName: '管理 一郎' });
    expect((await t.call(admin, { method: 'GET', url: '/api/v1/imports/999999' })).statusCode).toBe(404);
    expect((await t.call(sales, { method: 'GET', url: '/api/v1/imports' })).statusCode).toBe(403);
  });
});

describe('納品明細の書式テンプレートのアップロード', () => {
  it('multipart で xlsx を受け取り templates/delivery-notes に保存する（x: プレフィックスは外して保存）', async () => {
    const content = readFileSync(resolve(TEMPLATE_DIR, '納品明細.xlsx'));
    const { payload, headers } = multipart(
      {
        name: 'アップロード書式',
        headerCells: JSON.stringify({ customerName: 'B3' }),
        detailStartRow: '6',
        columnMap: JSON.stringify({ orderNo: 'B' }),
        isDefault: 'false',
      },
      { field: 'templateFile', name: '納品明細.xlsx', content },
    );
    const res = await t.call(admin, { method: 'POST', url: '/api/v1/delivery-note-formats', payload, headers });
    expect(res.statusCode, res.body).toBe(201);
    const f = res.json();
    expect(f).toMatchObject({ name: 'アップロード書式', detailStartRow: 6, headerCells: { customerName: 'B3' }, isDefault: false });
    expect(f.templateFileName).toMatch(/^uploaded-.+\.xlsx$/);
    const saved = resolve(DELIVERY_NOTE_TEMPLATE_DIR, f.templateFileName);
    try {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(saved); // 変換済みなのでそのまま読める
      expect(wb.worksheets.length).toBeGreaterThan(0);
    } finally {
      rmSync(saved, { force: true });
    }

    const bad = multipart({ name: 'x', headerCells: '{}', detailStartRow: '5', columnMap: '{}' }, { field: 'templateFile', name: 'x.xlsx', content: Buffer.from('nope') });
    expect((await t.call(admin, { method: 'POST', url: '/api/v1/delivery-note-formats', ...bad })).statusCode).toBe(400);
  });
});
