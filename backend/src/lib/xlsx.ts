/**
 * xlsx の読み込みの共通処理。
 * 現行業務の Excel（OpenXML SDK 製）は要素に `x:` 名前空間プレフィックスが付いていて ExcelJS で読めないため、
 * 読み込み前に xl/ 配下の XML から `x:` プレフィックスを外す。
 */
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

/** XML 文字列から `x:` プレフィックスを外す（xmlns:x を既定の名前空間にする） */
export function stripXPrefixFromXml(xml: string): string {
  if (!/<x:[A-Za-z]/.test(xml)) return xml;
  let out = xml.replace(/<(\/?)x:([A-Za-z])/g, '<$1$2');
  const hasDefaultNs = /<[A-Za-z][^>]*\sxmlns="/.test(out.slice(0, 2000));
  out = hasDefaultNs
    ? out.replace(/\sxmlns:x="[^"]*"/, '')
    : out.replace(/\sxmlns:x="([^"]*)"/, (_m, ns: string) => ` xmlns="${ns || MAIN_NS}"`);
  return out;
}

/** xlsx（zip）の xl/ 配下の XML（シート・共有文字列・ブック・スタイルなど）から `x:` プレフィックスを外す */
export async function stripXPrefix(content: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(content);
  let changed = false;
  for (const name of Object.keys(zip.files)) {
    if (!name.startsWith('xl/') || !name.endsWith('.xml') || zip.files[name]!.dir) continue;
    const xml = await zip.file(name)!.async('string');
    const fixed = stripXPrefixFromXml(xml);
    if (fixed !== xml) {
      zip.file(name, fixed);
      changed = true;
    }
  }
  if (!changed) return content;
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** プレフィックスを外してから ExcelJS で読む */
export async function loadWorkbook(content: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  // ExcelJS の型は古い Buffer 型を要求するため any で渡す
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await wb.xlsx.load((await stripXPrefix(content)) as any);
  return wb;
}

/** セルの値を文字列にする（空は null） */
export function cellText(v: ExcelJS.CellValue): string | null {
  if (v == null) return null;
  if (v instanceof Date) return excelDateToString(v);
  if (typeof v === 'object') {
    if ('richText' in v && Array.isArray(v.richText)) return emptyToNull(v.richText.map((r) => r.text).join(''));
    if ('result' in v) return cellText((v as { result?: ExcelJS.CellValue }).result ?? null);
    if ('text' in v) return emptyToNull(String((v as { text: unknown }).text));
    if ('error' in v) return null;
    return null;
  }
  return emptyToNull(String(v));
}

function emptyToNull(s: string): string | null {
  const t = s.trim();
  return t === '' ? null : t;
}

/** Excel の日付（ExcelJS は UTC 0:00 の Date で返す）→ YYYY-MM-DD */
function excelDateToString(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * セルの値を業務日付 YYYY-MM-DD にする。読めなければ undefined、空なら null。
 * Date・シリアル値・「2026/12/1」「2026-12-01」「2026年12月1日」を受ける。
 */
export function cellDate(v: ExcelJS.CellValue): string | null | undefined {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : excelDateToString(v);
  if (typeof v === 'number') {
    if (v < 1 || v > 2958465) return undefined;
    const ms = Math.round((v - 25569) * 86400 * 1000);
    return new Date(ms).toISOString().slice(0, 10);
  }
  if (typeof v === 'object' && 'result' in v) return cellDate((v as { result?: ExcelJS.CellValue }).result ?? null);
  const s = cellText(v);
  if (s == null) return null;
  const m = /^(\d{4})[/\-.年](\d{1,2})[/\-.月](\d{1,2})日?$/.exec(s);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return undefined;
  return dt.toISOString().slice(0, 10);
}

/** セルの値を整数にする（「1,000」「1000部」も可）。読めなければ undefined、空なら null */
export function cellInt(v: ExcelJS.CellValue): number | null | undefined {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isInteger(v) ? v : Math.round(v);
  if (typeof v === 'object' && !(v instanceof Date) && 'result' in v) {
    return cellInt((v as { result?: ExcelJS.CellValue }).result ?? null);
  }
  const s = cellText(v);
  if (s == null) return null;
  const n = s.replace(/[,，円部枚冊\s]/g, '').replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  if (!/^-?\d+(\.\d+)?$/.test(n)) return undefined;
  return Math.round(Number(n));
}
