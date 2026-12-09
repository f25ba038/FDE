/**
 * 既存 Excel の取込（/imports）。xlsx を読み → 行ごとに検証 →（dryRun=false なら）行ごとのトランザクションで登録し、
 * data_imports に履歴を残す。エラーの行は取り込まず、残りの行は取り込む。
 */
import type { DataImport, PrismaClient } from '@prisma/client';
import type ExcelJS from 'exceljs';
import { AppError } from '../plugins/errorHandler.js';
import { cellText, loadWorkbook } from '../lib/xlsx.js';
import { CustomerResolver, IssueSink, type ImportIssue, type ImportType, type Importer, type SheetRow } from './common.js';
import { customersImporter } from './customers.js';
import { itemsImporter } from './items.js';
import { ordersImporter } from './orders.js';
import { receptionsImporter } from './receptions.js';
import { shipmentsImporter } from './shipments.js';

export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
const MAX_ROWS = 10_000;

export interface ImportInput {
  importType: ImportType;
  fileName: string;
  content: Buffer;
  dryRun: boolean;
}

function colLetter(n: number): string {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function colNumber(col: string): number {
  return [...col].reduce((acc, c) => acc * 26 + (c.charCodeAt(0) - 64), 0);
}

/** 見出しの比較（全角半角・括弧・空白の違いを無視） */
function sameHeader(a: string, b: string): boolean {
  const n = (s: string) => s.normalize('NFKC').replace(/[\s()（）]/g, '');
  return n(a) === n(b);
}

function sheetRows(ws: ExcelJS.Worksheet): SheetRow[] {
  const rows: SheetRow[] = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    let hasValue = false;
    row.eachCell({ includeEmpty: false }, (cell) => {
      if (cellText(cell.value) != null) hasValue = true;
    });
    if (!hasValue) return; // 書式だけの空行は飛ばす
    rows.push({ row: rowNumber, get: (col) => row.getCell(colNumber(col)).value });
  });
  return rows;
}

function pickImporter(importType: ImportType, ws: ExcelJS.Worksheet, issues: IssueSink): Importer | null {
  switch (importType) {
    case 'ITEMS':
      return itemsImporter;
    case 'RECEPTIONS':
      return receptionsImporter;
    case 'ORDERS':
      return ordersImporter;
    case 'SHIPMENTS':
      return shipmentsImporter;
    case 'CUSTOMERS_FROM_LEDGERS': {
      const header = ws.getRow(1);
      for (let c = 1; c <= Math.max(header.cellCount, 1); c++) {
        if (sameHeader(cellText(header.getCell(c).value) ?? '', '顧客名')) return customersImporter(colLetter(c));
      }
      issues.error(1, null, '1行目に「顧客名」の列がありません。');
      return null;
    }
  }
}

function toJob(d: DataImport, importedByName: string | null) {
  return {
    id: d.id,
    importType: d.importType,
    fileName: d.fileName,
    status: d.status,
    totalRows: d.totalRows,
    successRows: d.successRows,
    errorRows: d.errorRows,
    errors: d.errors ? (JSON.parse(d.errors) as ImportIssue[]).map(({ row, column, message, level }) => ({ row, column, message, level })) : [],
    importedByName,
    createdAt: d.createdAt.toISOString(),
  };
}

async function userNames(prisma: PrismaClient, ids: (number | null)[]) {
  const list = [...new Set(ids.filter((x): x is number => x != null))];
  const users = await prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

export async function listImports(prisma: PrismaClient) {
  const rows = await prisma.dataImport.findMany({ orderBy: { id: 'desc' }, take: 200 });
  const names = await userNames(prisma, rows.map((r) => r.importedBy));
  return { items: rows.map((r) => toJob(r, r.importedBy != null ? (names.get(r.importedBy) ?? null) : null)) };
}

export async function getImport(prisma: PrismaClient, id: number) {
  const d = await prisma.dataImport.findUnique({ where: { id } });
  if (!d) throw new AppError('NOT_FOUND', '取込履歴が見つかりません。');
  const names = await userNames(prisma, [d.importedBy]);
  return toJob(d, d.importedBy != null ? (names.get(d.importedBy) ?? null) : null);
}

export async function runImport(prisma: PrismaClient, input: ImportInput, actorId: number) {
  if (!input.fileName.toLowerCase().endsWith('.xlsx')) {
    throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'file', message: 'xlsx ファイルを選んでください。' }]);
  }
  let wb: ExcelJS.Workbook;
  try {
    wb = await loadWorkbook(input.content);
  } catch {
    throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'file', message: 'Excel ファイル（xlsx）として読めません。' }]);
  }
  const ws = wb.worksheets[0];
  if (!ws) throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'file', message: 'シートがありません。' }]);

  const issues = new IssueSink();
  const rows = sheetRows(ws);
  if (rows.length > MAX_ROWS) {
    throw new AppError('VALIDATION_ERROR', undefined, [{ field: 'file', message: `1回に取り込めるのは ${MAX_ROWS} 行までです。` }]);
  }
  const importer = pickImporter(input.importType, ws, issues);

  // 見出しのチェック（列の並びが違うファイルは丸ごと取り込まない）
  let headerOk = importer != null;
  if (importer?.headers) {
    const header = ws.getRow(1);
    for (const [col, label] of Object.entries(importer.headers)) {
      const actual = cellText(header.getCell(colNumber(col)).value) ?? '';
      if (!sameHeader(actual, label)) {
        issues.error(1, col, `1行目の ${col} 列は「${label}」のはずですが「${actual}」です。テンプレートの列の並びを確認してください。`);
        headerOk = false;
      }
    }
  }

  let successRows = 0;
  let status: 'VALIDATED' | 'IMPORTED' | 'FAILED';
  const failedRows = new Set<number>();
  if (!headerOk || !importer) {
    status = 'FAILED';
    for (const r of rows) failedRows.add(r.row);
  } else {
    const plans = await importer.validate(prisma, rows, issues);
    for (const r of rows) if (issues.hasError(r.row)) failedRows.add(r.row);
    if (input.dryRun) {
      // 何もしない行（既存の顧客など）も成功に数える
      successRows = rows.length - failedRows.size;
      status = 'VALIDATED';
    } else {
      const resolver = await CustomerResolver.load(prisma);
      for (const plan of plans) {
        try {
          await prisma.$transaction(async (tx) => {
            await plan.execute(tx, { actorId, customerId: (t, name) => resolver.resolve(t, name, actorId) });
          });
          resolver.commit();
        } catch (err) {
          resolver.rollback();
          failedRows.add(plan.row);
          issues.error(plan.row, null, `登録できませんでした（${err instanceof Error ? err.message.split('\n').pop()?.trim() || err.name : String(err)}）。`);
        }
      }
      successRows = rows.length - failedRows.size;
      status = rows.length > 0 && successRows === 0 ? 'FAILED' : 'IMPORTED';
    }
  }

  const sorted = [...issues.list].sort((a, b) => a.row - b.row);
  const job = await prisma.dataImport.create({
    data: {
      importType: input.importType,
      fileName: input.fileName,
      status,
      totalRows: rows.length,
      successRows,
      errorRows: failedRows.size,
      errors: JSON.stringify(sorted),
      importedBy: actorId,
    },
  });
  const names = await userNames(prisma, [actorId]);
  return toJob(job, names.get(actorId) ?? null);
}
