import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

const here = dirname(fileURLToPath(import.meta.url));
/** 納品明細テンプレートの置き場所（backend/templates/delivery-notes） */
export const DELIVERY_NOTE_TEMPLATE_DIR = resolve(here, '../../../templates/delivery-notes');

/** delivery_note_formats の1行（JSON 列は解析済み） */
export interface DeliveryNoteLayout {
  templatePath: string;
  /** 項目キー → セル（例 customerName: 'B2'） */
  headerCells: Record<string, string>;
  /** 明細の開始行（標準は 5） */
  detailStartRow: number;
  /** 項目キー → 列（例 orderNo: 'A'） */
  columnMap: Record<string, string>;
}

export type CellValue = string | number | Date | null | undefined;

export interface DeliveryNoteData {
  /** customerName, issuerName など */
  header: Record<string, CellValue>;
  /** 明細行。キーは columnMap の項目キー（orderNo, thisQuantity, previousTotal, remainingQuantity …） */
  rows: Record<string, CellValue>[];
}

/** 日付文字列（YYYY-MM-DD）は Excel の日付として書く（テンプレートの日付書式を活かす） */
function toCell(v: CellValue): ExcelJS.CellValue {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(`${v}T00:00:00Z`);
  return v;
}

function write(ws: ExcelJS.Worksheet, address: string, v: CellValue): void {
  const cell = ws.getCell(address);
  const value = toCell(v);
  // テンプレートの数式（例 残数 =D5-E5-F5）は残し、計算結果だけ入れる
  if (cell.formula) {
    cell.value = { formula: cell.formula, result: value as ExcelJS.CellValue } as ExcelJS.CellFormulaValue;
    return;
  }
  cell.value = value;
}

/**
 * 現行の納品明細テンプレートを開き、書式（delivery_note_formats）のセル位置に値を書いて xlsx を返す。
 * テンプレートの罫線・列幅・書式はそのまま使う。
 */
export async function renderDeliveryNote(layout: DeliveryNoteLayout, data: DeliveryNoteData): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  // パスの外に出ないよう、ファイル名だけを使う
  await wb.xlsx.readFile(resolve(DELIVERY_NOTE_TEMPLATE_DIR, basename(layout.templatePath)));
  const ws = wb.worksheets[0];
  if (!ws) throw new Error('納品明細テンプレートにシートがありません');

  for (const [key, address] of Object.entries(layout.headerCells)) {
    if (key in data.header) write(ws, address, data.header[key]);
  }
  data.rows.forEach((row, i) => {
    const r = layout.detailStartRow + i;
    for (const [key, col] of Object.entries(layout.columnMap)) {
      if (key in row) write(ws, `${col}${r}`, row[key]);
    }
  });
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out as ArrayBuffer);
}
