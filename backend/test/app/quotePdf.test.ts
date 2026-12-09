import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildQuoteDocDefinition, loadQuotePdfData } from '../../src/documents/pdf/quote.js';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let sales: string;
let customer: string;
let storage: string;
let quoteId: number;
const prevStorage = process.env.STORAGE_DIR;

beforeAll(async () => {
  storage = mkdtempSync(join(tmpdir(), 'printlink-storage-'));
  process.env.STORAGE_DIR = storage;
  t = await createTestApp();
  sales = await t.login('sales@example.com');
  customer = await t.login('customer@example.com');
  const cust = await t.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
  const pt = await t.prisma.productType.findFirstOrThrow();
  const c = await t.prisma.case.create({
    data: {
      caseNo: 'RT-PDF-1',
      status: 'RECEIVED',
      customerId: cust.id,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: 'PDF テスト',
      productTypeId: pt.id,
      quantity: 1000,
      requestedDueDate: '2026-12-20',
    },
  });
  const res = await t.call(sales, {
    method: 'POST',
    url: `/api/v1/cases/${c.id}/quotes`,
    payload: {
      issueDate: '2026-12-02',
      note: '納品は2回に分けます',
      lines: [{ itemName: 'チラシ印刷', spec: 'A4 両面カラー', unit: '部', unitPrice: 12, quantity: 1000 }],
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  quoteId = res.json().id;
}, 60_000);

afterAll(async () => {
  await t.close();
  process.env.STORAGE_DIR = prevStorage;
  rmSync(storage, { recursive: true, force: true });
});

describe('見積書 PDF', () => {
  it('帳票設計の項目が入り、原価は出さない', async () => {
    const data = await loadQuotePdfData(t.prisma, quoteId);
    const text = JSON.stringify(buildQuoteDocDefinition(data!));
    for (const s of [
      '御見積書',
      '株式会社サンプル商事 御中',
      '発行日 2026-12-02',
      '有効期限',
      '回答納期',
      '値引き承認：不要',
      'チラシ印刷',
      'A4 両面カラー',
      '小計',
      '税込合計',
      '¥13,200',
      '納品は2回に分けます',
      '担当 営業 太郎',
    ]) {
      expect(text).toContain(s);
    }
    expect(text).not.toContain('原価');
  });

  it('下書きはプレビューを返す（顧客には見せない）', async () => {
    const res = await t.call(sales, { method: 'GET', url: `/api/v1/quotes/${quoteId}/pdf` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
    const portal = await t.call(customer, { method: 'GET', url: `/api/v1/portal/quotes/${quoteId}/pdf` });
    expect(portal.statusCode).toBe(404);
  }, 30_000);

  it('送付で documents に保存し、以後は同じファイルを返す。顧客も取得できる', async () => {
    const q = await t.prisma.quote.findUniqueOrThrow({ where: { id: quoteId } });
    const sent = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/quotes/${quoteId}/send`,
      payload: { version: q.version },
    });
    expect(sent.statusCode, sent.body).toBe(200);
    const after = await t.prisma.quote.findUniqueOrThrow({ where: { id: quoteId }, include: { document: true } });
    expect(after.document?.docType).toBe('QUOTE');
    expect(after.document?.fileName).toBe(`見積書_${q.quoteNo}-${q.revision}.pdf`);

    const a = await t.call(sales, { method: 'GET', url: `/api/v1/quotes/${quoteId}/pdf` });
    const b = await t.call(customer, { method: 'GET', url: `/api/v1/portal/quotes/${quoteId}/pdf` });
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(Buffer.compare(a.rawPayload, b.rawPayload)).toBe(0);
    expect(createHash('sha256').update(a.rawPayload).digest('hex')).toBe(after.document?.sha256);
  }, 30_000);

  it('顧客は社内向け URL を使えない・他社の顧客は 404', async () => {
    const staff = await t.call(customer, { method: 'GET', url: `/api/v1/quotes/${quoteId}/pdf` });
    expect(staff.statusCode).toBe(403);

    const other = await t.prisma.customer.create({ data: { customerCode: 'C99999', name: '他社' } });
    await t.prisma.user.update({ where: { email: 'customer@example.com' }, data: { customerId: other.id } });
    const otherCookie = await t.login('customer@example.com');
    const res = await t.call(otherCookie, { method: 'GET', url: `/api/v1/portal/quotes/${quoteId}/pdf` });
    expect(res.statusCode).toBe(404);
  });
});
