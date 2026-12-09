import iconv from 'iconv-lite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { costJournal, saleJournal } from '../../src/domain/journalRules.js';
import { postJournal } from '../../src/services/journalService.js';
import { createTestApp, type TestContext } from '../helpers/testApp.js';

let t: TestContext;
let acc: string;
let admin: string;
let sales: string;
const accountId = new Map<string, number>();

beforeAll(async () => {
  t = await createTestApp();
  acc = await t.login('accounting@example.com');
  admin = await t.login('admin@example.com');
  sales = await t.login('sales@example.com');
  for (const a of await t.prisma.account.findMany()) accountId.set(a.code, a.id);

  // 2026-10：売上 195,000＋税 19,500、原価 50,000＋税 5,000
  await t.prisma.$transaction(async (tx) => {
    const s = saleJournal({ amount: 195000, taxAmount: 19500 });
    await postJournal(tx, { date: '2026-10-05', sourceType: s.sourceType, description: '売上 テスト', lines: s.lines });
    const c = costJournal({ costType: 'PAPER', amount: 50000, taxAmount: 5000 });
    await postJournal(tx, { date: '2026-10-10', sourceType: c.sourceType, description: '用紙代', lines: c.lines });
  });
  // 2026-11：売上 10,000＋税 1,000
  await t.prisma.$transaction(async (tx) => {
    const s = saleJournal({ amount: 10000, taxAmount: 1000 });
    await postJournal(tx, { date: '2026-11-02', sourceType: s.sourceType, description: '売上 "株式会社" テスト', lines: s.lines });
  });
}, 120_000);

afterAll(async () => {
  await t.close();
});

describe('権限', () => {
  it('営業は会計 API を使えない', async () => {
    const res = await t.call(sales, { method: 'GET', url: '/api/v1/reports/trial-balance?period=2026-10' });
    expect(res.statusCode).toBe(403);
  });
});

describe('勘定科目マスタ', () => {
  it('一覧・作成・更新ができ、システム科目のコードは変えられない', async () => {
    const list = await t.call(acc, { method: 'GET', url: '/api/v1/accounts' });
    expect(list.statusCode).toBe(200);
    expect(list.json().items.some((a: { code: string }) => a.code === '1130')).toBe(true);

    const created = await t.call(acc, {
      method: 'POST',
      url: '/api/v1/accounts',
      payload: { code: '6120', name: '通信費', category: 'EXPENSE', normalSide: 'DEBIT' },
    });
    expect(created.statusCode).toBe(201);
    const dup = await t.call(acc, {
      method: 'POST',
      url: '/api/v1/accounts',
      payload: { code: '6120', name: '重複', category: 'EXPENSE', normalSide: 'DEBIT' },
    });
    expect(dup.statusCode).toBe(409);

    const upd = await t.call(acc, {
      method: 'PATCH',
      url: `/api/v1/accounts/${created.json().id}`,
      payload: { code: '6120', name: '通信費（変更）', category: 'EXPENSE', normalSide: 'DEBIT', yayoiName: '通信費' },
    });
    expect(upd.statusCode).toBe(200);
    expect(upd.json().name).toBe('通信費（変更）');

    const sys = await t.prisma.account.findUnique({ where: { code: '1130' } });
    if (sys?.isSystem) {
      const bad = await t.call(acc, {
        method: 'PATCH',
        url: `/api/v1/accounts/${sys.id}`,
        payload: { code: '1131', name: sys.name, category: sys.category, normalSide: sys.normalSide },
      });
      expect(bad.statusCode).toBe(422);
    }
  });
});

describe('仕訳', () => {
  it('手動仕訳を登録でき、貸借不一致は 422', async () => {
    const ok = await t.call(acc, {
      method: 'POST',
      url: '/api/v1/journal-entries',
      payload: {
        entryDate: '2026-11-20',
        description: '入金差額',
        lines: [
          { side: 'DEBIT', accountId: accountId.get('7120'), amount: 100 },
          { side: 'CREDIT', accountId: accountId.get('1130'), amount: 100 },
        ],
      },
    });
    expect(ok.statusCode).toBe(201);
    const body = ok.json();
    expect(body.sourceType).toBe('MANUAL');
    expect(body.lines).toHaveLength(2);
    expect(body.createdByName).toBe('経理 三郎');

    const bad = await t.call(acc, {
      method: 'POST',
      url: '/api/v1/journal-entries',
      payload: {
        entryDate: '2026-11-20',
        description: '不一致',
        lines: [
          { side: 'DEBIT', accountId: accountId.get('7120'), amount: 100 },
          { side: 'CREDIT', accountId: accountId.get('1130'), amount: 99 },
        ],
      },
    });
    expect(bad.statusCode).toBe(422);

    // 逆仕訳
    const rev = await t.call(acc, {
      method: 'POST',
      url: `/api/v1/journal-entries/${body.id}/reverse`,
      payload: { entryDate: '2026-11-21', reason: '入力誤り' },
    });
    expect(rev.statusCode).toBe(201);
    expect(rev.json().sourceType).toBe('REVERSAL');
    expect(rev.json().reversalOfId).toBe(body.id);
    expect(rev.json().lines[0].side).toBe('CREDIT');

    const again = await t.call(acc, {
      method: 'POST',
      url: `/api/v1/journal-entries/${body.id}/reverse`,
      payload: { entryDate: '2026-11-21', reason: '二重' },
    });
    expect(again.statusCode).toBe(422);

    const got = await t.call(acc, { method: 'GET', url: `/api/v1/journal-entries/${body.id}` });
    expect(got.json().reversedById).toBe(rev.json().id);
  });

  it('自動仕訳は逆仕訳できない', async () => {
    const sale = await t.prisma.journalEntry.findFirst({ where: { sourceType: 'SALE' } });
    const res = await t.call(acc, {
      method: 'POST',
      url: `/api/v1/journal-entries/${sale!.id}/reverse`,
      payload: { entryDate: '2026-11-21', reason: 'x' },
    });
    expect(res.statusCode).toBe(422);
  });

  it('一覧を期間・科目で絞り込める', async () => {
    const res = await t.call(acc, {
      method: 'GET',
      url: `/api/v1/journal-entries?from=2026-10-01&to=2026-10-31&accountId=${accountId.get('5110')}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(1);
    expect(res.json().items[0].description).toBe('用紙代');
  });
});

describe('帳簿', () => {
  it('試算表は貸借合計が一致する', async () => {
    const res = await t.call(acc, { method: 'GET', url: '/api/v1/reports/trial-balance?period=2026-10' });
    expect(res.statusCode).toBe(200);
    const tb = res.json();
    expect(tb.isBalanced).toBe(true);
    expect(tb.debitTotal).toBe(tb.creditTotal);
    expect(tb.debitTotal).toBe(214500 + 55000);
    const ar = tb.rows.find((r: { accountCode: string }) => r.accountCode === '1130');
    expect(ar.closingBalance).toBe(214500);

    const nov = (await t.call(acc, { method: 'GET', url: '/api/v1/reports/trial-balance?period=2026-11' })).json();
    expect(nov.isBalanced).toBe(true);
    const arNov = nov.rows.find((r: { accountCode: string }) => r.accountCode === '1130');
    expect(arNov.openingBalance).toBe(214500);
    expect(arNov.closingBalance).toBe(214500 + 11000);
  });

  it('総勘定元帳：前月繰越・残高・相手科目', async () => {
    const res = await t.call(acc, {
      method: 'GET',
      url: `/api/v1/reports/general-ledger?accountId=${accountId.get('1130')}&from=2026-11-01&to=2026-11-30`,
    });
    expect(res.statusCode).toBe(200);
    const gl = res.json();
    expect(gl.openingBalance).toBe(214500);
    expect(gl.rows[0].counterAccountName).toBe('諸口');
    expect(gl.rows[0].balance).toBe(225500);
    expect(gl.closingBalance).toBe(225500);
  });

  it('仕訳帳 JSON・PDF・Excel', async () => {
    const json = await t.call(acc, { method: 'GET', url: '/api/v1/reports/journal?from=2026-10-01&to=2026-10-31' });
    expect(json.json().items).toHaveLength(2);

    const pdf = await t.call(acc, { method: 'GET', url: '/api/v1/reports/journal?from=2026-10-01&to=2026-10-31&format=pdf' });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');

    const xlsx = await t.call(acc, { method: 'GET', url: '/api/v1/reports/trial-balance?period=2026-10&format=xlsx' });
    expect(xlsx.statusCode).toBe(200);
    expect(xlsx.headers['content-type']).toContain('spreadsheetml');
    expect(xlsx.rawPayload.subarray(0, 2).toString()).toBe('PK');

    const glPdf = await t.call(acc, {
      method: 'GET',
      url: `/api/v1/reports/general-ledger?accountId=${accountId.get('1130')}&from=2026-10-01&to=2026-10-31&format=pdf`,
    });
    expect(glPdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  }, 60_000);

  it('月次集計：売上・原価・粗利・売掛金', async () => {
    const res = await t.call(acc, { method: 'GET', url: '/api/v1/reports/monthly-summary?fromPeriod=2026-10&toPeriod=2026-11' });
    expect(res.statusCode).toBe(200);
    const [oct, nov] = res.json().items;
    expect(oct).toMatchObject({ period: '2026-10', salesAmount: 195000, costAmount: 50000, grossProfit: 145000, receivableBalance: 214500 });
    expect(nov.period).toBe('2026-11');
    expect(nov.salesAmount).toBe(10000);
  });
});

describe('会計ソフト向け CSV', () => {
  it('弥生形式は Shift_JIS で出る', async () => {
    const res = await t.call(acc, { method: 'GET', url: '/api/v1/exports/journals?from=2026-10-01&to=2026-10-31&format=yayoi' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('Shift_JIS');
    const buf = res.rawPayload;
    // 「売上」は UTF-8 では E5 A3 B2 だが Shift_JIS では 94 84 8F E3
    expect(buf.includes(Buffer.from('売上', 'utf8'))).toBe(false);
    expect(buf.includes(iconv.encode('売上', 'Shift_JIS'))).toBe(true);
    const text = iconv.decode(buf, 'Shift_JIS');
    const rows = text.trim().split('\r\n');
    // 売上は 3 行仕訳（複合：2110/2100/2101）、原価も 3 行
    expect(rows).toHaveLength(6);
    expect(rows[0]!.split(',')[0]).toBe('2110');
    expect(rows[2]!.split(',')[0]).toBe('2101');
    expect(rows[0]!.split(',')[3]).toBe('2026/10/05');
    expect(rows[0]!.split(',')).toHaveLength(25);
  });

  it('汎用形式は UTF-8 BOM 付き・ヘッダーあり', async () => {
    const res = await t.call(acc, { method: 'GET', url: '/api/v1/exports/journals?from=2026-11-01&to=2026-11-30&format=generic' });
    expect(res.statusCode).toBe(200);
    const buf = res.rawPayload;
    expect([...buf.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = buf.toString('utf8').slice(1);
    expect(text.split('\r\n')[0]).toBe('仕訳番号,日付,行番号,貸借,科目コード,科目名,金額,税区分,顧客コード,案件番号,摘要');
    expect(text).toContain('"売上 ""株式会社"" テスト"');
  });
});

describe('月次締め', () => {
  it('前月が締まっていないと締められない', async () => {
    const res = await t.call(acc, { method: 'POST', url: '/api/v1/accounting-periods/2026-11/close' });
    expect(res.statusCode).toBe(422);
  });

  it('締めた月には仕訳を作れず、解除は管理者のみ', async () => {
    const closed = await t.call(acc, { method: 'POST', url: '/api/v1/accounting-periods/2026-10/close' });
    expect(closed.statusCode).toBe(200);
    expect(closed.json()).toMatchObject({ period: '2026-10', status: 'CLOSED', closedByName: '経理 三郎' });

    const twice = await t.call(acc, { method: 'POST', url: '/api/v1/accounting-periods/2026-10/close' });
    expect(twice.statusCode).toBe(422);

    // API の手動仕訳も、postJournal 直呼びも拒否される
    const api = await t.call(acc, {
      method: 'POST',
      url: '/api/v1/journal-entries',
      payload: {
        entryDate: '2026-10-31',
        description: '締め後',
        lines: [
          { side: 'DEBIT', accountId: accountId.get('7120'), amount: 1 },
          { side: 'CREDIT', accountId: accountId.get('1130'), amount: 1 },
        ],
      },
    });
    expect(api.statusCode).toBe(422);
    expect(api.json().message).toContain('締め済み');
    const s = saleJournal({ amount: 100, taxAmount: 10 });
    await expect(
      t.prisma.$transaction((tx) => postJournal(tx, { date: '2026-10-15', sourceType: 'SALE', description: 'x', lines: s.lines })),
    ).rejects.toThrow(/締め済み/);

    const list = await t.call(acc, { method: 'GET', url: '/api/v1/accounting-periods' });
    expect(list.json().items.find((p: { period: string }) => p.period === '2026-10').status).toBe('CLOSED');
    expect(list.json().items.find((p: { period: string }) => p.period === '2026-11').status).toBe('OPEN');

    // 11月を締めると 10月は解除できない
    expect((await t.call(acc, { method: 'POST', url: '/api/v1/accounting-periods/2026-11/close' })).statusCode).toBe(200);
    const blocked = await t.call(admin, { method: 'POST', url: '/api/v1/accounting-periods/2026-10/reopen', payload: { reason: '訂正' } });
    expect(blocked.statusCode).toBe(422);

    const byAcc = await t.call(acc, { method: 'POST', url: '/api/v1/accounting-periods/2026-11/reopen', payload: { reason: '訂正' } });
    expect(byAcc.statusCode).toBe(403);
    const reopened = await t.call(admin, { method: 'POST', url: '/api/v1/accounting-periods/2026-11/reopen', payload: { reason: '訂正' } });
    expect(reopened.statusCode).toBe(200);
    expect(reopened.json().status).toBe('OPEN');
  });

  it('解除の理由・実行者・日時を accounting_periods に保存する', async () => {
    const acc = await t.login('accounting@example.com');
    const admin = await t.login('admin@example.com');
    expect((await t.call(acc, { method: 'POST', url: '/api/v1/accounting-periods/2026-11/close' })).statusCode).toBe(200);
    const res = await t.call(admin, {
      method: 'POST',
      url: '/api/v1/accounting-periods/2026-11/reopen',
      payload: { reason: '請求書の訂正のため' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'OPEN', reopenReason: '請求書の訂正のため' });
    expect(res.json().reopenedByName).toBeTruthy();
    const row = await t.prisma.accountingPeriod.findUniqueOrThrow({ where: { period: '2026-11' } });
    const adminUser = await t.prisma.user.findUniqueOrThrow({ where: { email: 'admin@example.com' } });
    expect(row).toMatchObject({ status: 'OPEN', reopenReason: '請求書の訂正のため', reopenedBy: adminUser.id });
    expect(row.reopenedAt).toBeInstanceOf(Date);
  });
});
