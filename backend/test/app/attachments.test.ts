import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let sales: string;
let shipping: string;
let storage: string;
let caseId: number;
const prevStorage = process.env.STORAGE_DIR;

function multipart(fileName: string, content: Buffer, contentType = 'application/pdf') {
  const boundary = '----printlinkTestBoundary';
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: ${contentType}\r\n\r\n`,
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { body, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

beforeAll(async () => {
  storage = mkdtempSync(join(tmpdir(), 'printlink-storage-'));
  process.env.STORAGE_DIR = storage;
  t = await createTestApp();
  sales = await t.login('sales@example.com');
  shipping = await t.login('shipping@example.com');
  const cust = await t.prisma.customer.findFirstOrThrow({ where: { customerCode: 'C00001' } });
  const pt = await t.prisma.productType.findFirstOrThrow();
  const c = await t.prisma.case.create({
    data: {
      caseNo: 'RT-ATT-1',
      status: 'RECEIVED',
      customerId: cust.id,
      receivedDate: '2026-12-01',
      source: 'EMAIL',
      title: '添付テスト',
      productTypeId: pt.id,
      quantity: 1000,
      requestedDueDate: '2026-12-20',
    },
  });
  caseId = c.id;
}, 60_000);

afterAll(async () => {
  await t.close();
  process.env.STORAGE_DIR = prevStorage;
  rmSync(storage, { recursive: true, force: true });
});

describe('添付ファイル', () => {
  it('multipart でアップロードし、一覧・ダウンロードできる。履歴に残る', async () => {
    const content = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x0d, 0x0a, 0x00, 0xff, 0x41]);
    const { body, headers } = multipart('入稿データ.pdf', content);
    const up = await t.call(sales, { method: 'POST', url: `/api/v1/cases/${caseId}/attachments`, payload: body, headers });
    expect(up.statusCode, up.body).toBe(201);
    const a = up.json();
    expect(a).toMatchObject({
      caseId,
      fileName: '入稿データ.pdf',
      sizeBytes: content.length,
      contentType: 'application/pdf',
      uploadedByName: '営業 太郎',
    });

    const list = await t.call(shipping, { method: 'GET', url: `/api/v1/cases/${caseId}/attachments` });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.map((x: { id: number }) => x.id)).toContain(a.id);

    const dl = await t.call(shipping, { method: 'GET', url: `/api/v1/attachments/${a.id}/file` });
    expect(dl.statusCode).toBe(200);
    expect(Buffer.compare(dl.rawPayload, content)).toBe(0);
    expect(String(dl.headers['content-disposition'])).toContain(encodeURIComponent('入稿データ.pdf'));

    const acts = await t.prisma.caseActivity.findMany({ where: { caseId, type: 'ATTACHMENT_ADDED' } });
    expect(acts.length).toBeGreaterThan(0);
  });

  it('JSON（base64）でも受ける', async () => {
    const res = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${caseId}/attachments`,
      payload: { fileName: 'memo.txt', contentBase64: Buffer.from('hello').toString('base64'), contentType: 'text/plain' },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().sizeBytes).toBe(5);
  });

  it('出荷担当はアップロードできない・ファイルなしは 400・無い案件と添付は 404', async () => {
    const { body, headers } = multipart('a.pdf', Buffer.from('x'));
    const forbidden = await t.call(shipping, {
      method: 'POST',
      url: `/api/v1/cases/${caseId}/attachments`,
      payload: body,
      headers,
    });
    expect(forbidden.statusCode).toBe(403);

    const empty = await t.call(sales, {
      method: 'POST',
      url: `/api/v1/cases/${caseId}/attachments`,
      payload: Buffer.from('--b--\r\n'),
      headers: { 'content-type': 'multipart/form-data; boundary=b' },
    });
    expect(empty.statusCode).toBe(400);

    const noCase = await t.call(sales, { method: 'GET', url: '/api/v1/cases/999999/attachments' });
    expect(noCase.statusCode).toBe(404);
    const noFile = await t.call(sales, { method: 'GET', url: '/api/v1/attachments/999999/file' });
    expect(noFile.statusCode).toBe(404);
  });
});
