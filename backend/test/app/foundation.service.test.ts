import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderPdf } from '../../src/documents/pdf/base.js';
import { JournalRuleError, saleJournal } from '../../src/domain/journalRules.js';
import { saveDocument } from '../../src/services/documentService.js';
import { postJournal } from '../../src/services/journalService.js';
import { notify } from '../../src/services/notificationService.js';
import { recordSaleForShipment } from '../../src/services/salesService.js';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
beforeAll(async () => {
  t = await createTestApp();
}, 60_000);
afterAll(() => t.close());

describe('シード（段階2・3のマスタ）', () => {
  it('勘定科目・配送業者・入稿チェック項目・標準の納品明細書式・登録番号が入っている', async () => {
    expect(await t.prisma.account.count()).toBe(16);
    expect(await t.prisma.carrier.count()).toBeGreaterThan(0);
    expect(await t.prisma.checklistItem.count()).toBe(8);
    expect(await t.prisma.deliveryNoteFormat.findFirst({ where: { isDefault: true } })).toMatchObject({ name: '標準', detailStartRow: 5 });
    expect((await t.prisma.companySetting.findUnique({ where: { id: 1 } }))?.invoiceRegistrationNo).toBe('T1234567890123');
    const acc = await t.prisma.user.findUnique({ where: { email: 'accounting@example.com' } });
    expect(acc?.canApproveDiscount).toBe(true);
  });
});

describe('notify', () => {
  it('ロールと個別指定の和集合に、重複なく通知を作る', async () => {
    const sales = await t.prisma.user.findUniqueOrThrow({ where: { email: 'sales@example.com' } });
    const prodCount = await t.prisma.user.count({ where: { role: 'PRODUCTION', isActive: true } });
    const n = await notify(t.prisma, {
      event: 'DUE_DATE_INQUIRY_REQUESTED',
      roles: ['PRODUCTION'],
      userIds: [sales.id],
      caseId: undefined,
      title: '納期確認の依頼',
      body: 'テスト',
    });
    expect(n).toBe(prodCount + 1);
    const rows = await t.prisma.notification.findMany({ where: { eventType: 'DUE_DATE_INQUIRY_REQUESTED' } });
    expect(rows).toHaveLength(prodCount + 1);
    expect(rows.every((r) => r.emailStatus === 'PENDING' && r.readAt === null)).toBe(true);
  });

  it('宛先が0人なら何も作らない・メール不要のイベントは NONE', async () => {
    expect(await notify(t.prisma, { event: 'READY_TO_SHIP', userIds: [], title: 'x' })).toBe(0);
    await notify(t.prisma, { event: 'READY_TO_SHIP', roles: ['SHIPPING'], title: '出荷可能' });
    const row = await t.prisma.notification.findFirstOrThrow({ where: { eventType: 'READY_TO_SHIP' } });
    expect(row.emailStatus).toBe('NONE');
  });
});

describe('postJournal', () => {
  it('貸借一致の仕訳をヘッダー＋明細で保存し、J 番号を振る', async () => {
    const entry = await t.prisma.$transaction((tx) =>
      postJournal(tx, { date: '2026-12-09', sourceType: 'SALE', description: '売上', lines: saleJournal({ amount: 1000, taxAmount: 100 }).lines }),
    );
    expect(entry.journalNo).toMatch(/^J2612-\d{5}$/);
    expect(entry.period).toBe('2026-12');
    const lines = await t.prisma.journalLine.findMany({ where: { journalEntryId: entry.id }, orderBy: { lineNo: 'asc' } });
    expect(lines.map((l) => [l.side, l.amount])).toEqual([
      ['DEBIT', 1100],
      ['CREDIT', 1000],
      ['CREDIT', 100],
    ]);
  });

  it('貸借が一致しなければ JournalRuleError で、何も保存しない', async () => {
    const before = await t.prisma.journalEntry.count();
    await expect(
      t.prisma.$transaction((tx) =>
        postJournal(tx, {
          date: '2026-12-09',
          sourceType: 'MANUAL',
          description: '不一致',
          lines: [
            { side: 'DEBIT', accountCode: '1130', amount: 1000 },
            { side: 'CREDIT', accountCode: '4110', amount: 900 },
          ],
        }),
      ),
    ).rejects.toBeInstanceOf(JournalRuleError);
    expect(await t.prisma.journalEntry.count()).toBe(before);
  });

  it('締めた会計月には作れない', async () => {
    await t.prisma.accountingPeriod.create({ data: { period: '2026-10', status: 'CLOSED' } });
    await expect(
      t.prisma.$transaction((tx) =>
        postJournal(tx, { date: '2026-10-15', sourceType: 'SALE', description: 'x', lines: saleJournal({ amount: 10, taxAmount: 1 }).lines }),
      ),
    ).rejects.toBeInstanceOf(JournalRuleError);
  });
});

describe('recordSaleForShipment（未実装の形だけ）', () => {
  it('null を返す', async () => {
    expect(await t.prisma.$transaction((tx) => recordSaleForShipment(tx, 1))).toBeNull();
  });
});

describe('renderPdf / saveDocument', () => {
  it('日本語の PDF を作り、STORAGE_DIR に保存して documents に記録する', async () => {
    const pdf = await renderPdf({ content: [{ text: '御見積書 株式会社サンプル商事 御中', fontSize: 16 }] });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).toContain('NotoSansJP-Regular'); // 日本語フォントが埋め込まれている

    const dir = mkdtempSync(join(tmpdir(), 'printlink-storage-'));
    const prev = process.env.STORAGE_DIR;
    process.env.STORAGE_DIR = dir;
    try {
      const doc = await saveDocument(t.prisma, { docType: 'QUOTE', fileName: '見積書_Q2612-0001.pdf', content: pdf });
      expect(doc.storedPath).toMatch(/^documents\/\d{6}\/.+\.pdf$/);
      expect(doc.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(readFileSync(join(dir, doc.storedPath)).equals(pdf)).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.STORAGE_DIR;
      else process.env.STORAGE_DIR = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
