import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { generalLedgerXlsx, journalXlsx, trialBalanceXlsx } from '../documents/excel/ledger.js';
import { generalLedgerPdf, journalPdf, trialBalancePdf } from '../documents/pdf/ledger.js';
import { requireRole } from '../plugins/auth.js';
import { exportJournalsCsv } from '../services/exportService.js';
import {
  createAccount,
  createManualJournal,
  generalLedger,
  getJournalEntry,
  journalReport,
  listAccounts,
  listJournalEntries,
  monthlySummary,
  reverseManualJournal,
  trialBalance,
  updateAccount,
} from '../services/ledgerService.js';
import { closePeriod, closingWarnings, listPeriods, reopenPeriod } from '../services/periodService.js';
import { DateStr, PageQuery } from './cases.js';

/** 段階3 会計：勘定科目・仕訳・帳簿・月次締め・会計ソフト向け CSV（05_API設計.md §2.7、08_会計設計.md） */

const ACCOUNTING = ['ACCOUNTING', 'ADMIN'] as const;

const PeriodStr = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, '会計月は YYYY-MM で入力してください。');
const Side = z.enum(['DEBIT', 'CREDIT']);
const SourceType = z.enum(['SALE', 'SALE_CANCEL', 'INVOICE_ADJUST', 'PAYMENT', 'PAYMENT_CANCEL', 'COST', 'MANUAL', 'REVERSAL']);
const Format = z.enum(['json', 'pdf', 'xlsx']).default('json');

const AccountInput = z.object({
  code: z.string().regex(/^\d{4}$/, '科目コードは4桁の数字です。'),
  name: z.string().min(1).max(50),
  category: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']),
  normalSide: Side,
  yayoiName: z.string().max(50).nullish(),
  isActive: z.boolean().optional(),
});
const AccountIdParam = z.object({ accountId: z.coerce.number().int().positive() });

const JournalListQuery = z.object({
  from: DateStr.optional(),
  to: DateStr.optional(),
  accountId: z.coerce.number().int().optional(),
  sourceType: SourceType.optional(),
  ...PageQuery,
});
const JournalCreate = z.object({
  entryDate: DateStr,
  description: z.string().min(1).max(200),
  lines: z
    .array(
      z.object({
        side: Side,
        accountId: z.number().int(),
        amount: z.number().int().min(1),
        taxCategory: z.string().max(30).nullish(),
        customerId: z.number().int().nullish(),
        caseId: z.number().int().nullish(),
        description: z.string().max(200).nullish(),
      }),
    )
    .min(2),
});
const JournalIdParam = z.object({ journalEntryId: z.coerce.number().int().positive() });
const ReverseRequest = z.object({ entryDate: DateStr, reason: z.string().min(1).max(500) });

const RangeQuery = z
  .object({ from: DateStr, to: DateStr, format: Format })
  .refine((q) => q.from <= q.to, { message: '期間の指定が逆です。', path: ['to'] });
const LedgerQuery = z
  .object({ accountId: z.coerce.number().int().positive(), from: DateStr, to: DateStr, format: Format })
  .refine((q) => q.from <= q.to, { message: '期間の指定が逆です。', path: ['to'] });
const TrialBalanceQuery = z.object({ period: PeriodStr, format: Format });
const SummaryQuery = z.object({ fromPeriod: PeriodStr, toPeriod: PeriodStr });
const PeriodParam = z.object({ period: PeriodStr });
const ReopenRequest = z.object({ reason: z.string().min(1).max(500) });
const ExportQuery = z
  .object({ from: DateStr, to: DateStr, format: z.enum(['yayoi', 'generic']) })
  .refine((q) => q.from <= q.to, { message: '期間の指定が逆です。', path: ['to'] });

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function sendFile(reply: FastifyReply, body: Buffer, contentType: string, filename: string) {
  return reply
    .header('Content-Type', contentType)
    .header('Content-Disposition', `attachment; filename="${filename}"`)
    .send(body);
}

export async function accountingRoutes(app: FastifyInstance): Promise<void> {
  // ---------------- 勘定科目マスタ
  // operationId: listAccounts
  app.get('/accounts', async (request) => {
    requireRole(request, ...ACCOUNTING);
    return listAccounts(app.prisma);
  });

  // operationId: createAccount
  app.post('/accounts', async (request, reply) => {
    requireRole(request, ...ACCOUNTING);
    return reply.status(201).send(await createAccount(app.prisma, AccountInput.parse(request.body ?? {})));
  });

  // operationId: updateAccount
  app.patch('/accounts/:accountId', async (request) => {
    requireRole(request, ...ACCOUNTING);
    const { accountId } = AccountIdParam.parse(request.params);
    return updateAccount(app.prisma, accountId, AccountInput.parse(request.body ?? {}));
  });

  // ---------------- 仕訳
  // operationId: listJournalEntries
  app.get('/journal-entries', async (request) => {
    requireRole(request, ...ACCOUNTING);
    return listJournalEntries(app.prisma, JournalListQuery.parse(request.query ?? {}));
  });

  // operationId: createJournalEntry（J8 手動仕訳）
  app.post('/journal-entries', async (request, reply) => {
    const user = requireRole(request, ...ACCOUNTING);
    const body = JournalCreate.parse(request.body ?? {});
    return reply.status(201).send(await createManualJournal(app.prisma, body, user.id));
  });

  // operationId: getJournalEntry
  app.get('/journal-entries/:journalEntryId', async (request) => {
    requireRole(request, ...ACCOUNTING);
    const { journalEntryId } = JournalIdParam.parse(request.params);
    return getJournalEntry(app.prisma, journalEntryId);
  });

  // operationId: reverseJournalEntry（手動仕訳のみ）
  app.post('/journal-entries/:journalEntryId/reverse', async (request, reply) => {
    const user = requireRole(request, ...ACCOUNTING);
    const { journalEntryId } = JournalIdParam.parse(request.params);
    const body = ReverseRequest.parse(request.body ?? {});
    return reply.status(201).send(await reverseManualJournal(app.prisma, journalEntryId, body, user.id));
  });

  // ---------------- 帳簿
  // operationId: getJournalReport（仕訳帳 F14-03）
  app.get('/reports/journal', async (request, reply) => {
    requireRole(request, ...ACCOUNTING);
    const q = RangeQuery.parse(request.query ?? {});
    const items = await journalReport(app.prisma, q.from, q.to);
    const name = `journal_${q.from}_${q.to}`;
    if (q.format === 'pdf') return sendFile(reply, await journalPdf(items, q.from, q.to), 'application/pdf', `${name}.pdf`);
    if (q.format === 'xlsx') return sendFile(reply, await journalXlsx(items, q.from, q.to), XLSX, `${name}.xlsx`);
    return { items };
  });

  // operationId: getGeneralLedger（総勘定元帳 F14-04）
  app.get('/reports/general-ledger', async (request, reply) => {
    requireRole(request, ...ACCOUNTING);
    const q = LedgerQuery.parse(request.query ?? {});
    const gl = await generalLedger(app.prisma, q.accountId, q.from, q.to);
    const name = `general-ledger_${gl.accountCode}_${q.from}_${q.to}`;
    if (q.format === 'pdf') return sendFile(reply, await generalLedgerPdf(gl), 'application/pdf', `${name}.pdf`);
    if (q.format === 'xlsx') return sendFile(reply, await generalLedgerXlsx(gl), XLSX, `${name}.xlsx`);
    return gl;
  });

  // operationId: getTrialBalance（残高試算表 F14-05）
  app.get('/reports/trial-balance', async (request, reply) => {
    requireRole(request, ...ACCOUNTING);
    const q = TrialBalanceQuery.parse(request.query ?? {});
    const tb = await trialBalance(app.prisma, q.period);
    const name = `trial-balance_${q.period}`;
    if (q.format === 'pdf') return sendFile(reply, await trialBalancePdf(tb), 'application/pdf', `${name}.pdf`);
    if (q.format === 'xlsx') return sendFile(reply, await trialBalanceXlsx(tb), XLSX, `${name}.xlsx`);
    return tb;
  });

  // operationId: getMonthlySummary（月次集計 F14-06）
  app.get('/reports/monthly-summary', async (request) => {
    requireRole(request, ...ACCOUNTING);
    const q = SummaryQuery.parse(request.query ?? {});
    return { items: await monthlySummary(app.prisma, q.fromPeriod, q.toPeriod) };
  });

  // ---------------- 月次締め
  // operationId: listAccountingPeriods
  app.get('/accounting-periods', async (request) => {
    requireRole(request, ...ACCOUNTING);
    return { items: await listPeriods(app.prisma) };
  });

  // operationId: getAccountingPeriodWarnings（締め前の警告。締めは止めない）
  app.get('/accounting-periods/:period/warnings', async (request) => {
    requireRole(request, ...ACCOUNTING);
    const { period } = PeriodParam.parse(request.params);
    return closingWarnings(app.prisma, period);
  });

  // operationId: closeAccountingPeriod
  app.post('/accounting-periods/:period/close', async (request) => {
    const user = requireRole(request, ...ACCOUNTING);
    const { period } = PeriodParam.parse(request.params);
    return closePeriod(app.prisma, period, user.id);
  });

  // operationId: reopenAccountingPeriod（管理者のみ）
  app.post('/accounting-periods/:period/reopen', async (request) => {
    const user = requireRole(request, 'ADMIN');
    const { period } = PeriodParam.parse(request.params);
    const { reason } = ReopenRequest.parse(request.body ?? {});
    const result = await reopenPeriod(app.prisma, period, { reason, userId: user.id });
    request.log.info({ period, reason, userId: user.id }, 'accounting period reopened');
    return result;
  });

  // ---------------- 会計ソフト向け CSV
  // operationId: exportJournalsCsv
  app.get('/exports/journals', async (request, reply) => {
    requireRole(request, ...ACCOUNTING);
    const q = ExportQuery.parse(request.query ?? {});
    const file = await exportJournalsCsv(app.prisma, q.from, q.to, q.format);
    return sendFile(reply, file.body, file.contentType, file.filename);
  });
}
