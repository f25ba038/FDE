import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import pdfmake from 'pdfmake';
import type { TDocumentDefinitions, TFontDictionary } from 'pdfmake/interfaces.js';

const here = dirname(fileURLToPath(import.meta.url));
/** 同梱の Noto Sans JP（notofonts/noto-cjk の SubsetOTF、SIL OFL 1.1。backend/templates/fonts/OFL.txt） */
const FONT_DIR = resolve(here, '../../../templates/fonts');
const BUNDLED_REGULAR = resolve(FONT_DIR, 'NotoSansJP-Regular.otf');
const BUNDLED_BOLD = resolve(FONT_DIR, 'NotoSansJP-Bold.otf');

/**
 * 使うフォントを決める。
 * 1. 環境変数 PDF_FONT_PATH（.ttf / .otf）があればそれ（太字も同じファイル）
 * 2. 同梱の backend/templates/fonts/NotoSansJP-Regular.otf / -Bold.otf
 * 3. どちらも無ければ pdfmake 組み込みの Roboto（日本語は化ける）
 *    TODO: フォントが無い環境で Roboto に落ちたら起動時に警告を出す
 * 斜体は日本語フォントに無いため、通常・太字と同じファイルを使う。
 */
function resolveFonts(): { fonts: TFontDictionary; defaultFont: string; files: string[] } {
  const custom = process.env.PDF_FONT_PATH;
  if (custom && existsSync(custom)) {
    const f = resolve(custom);
    return { fonts: { NotoSansJP: { normal: f, bold: f, italics: f, bolditalics: f } }, defaultFont: 'NotoSansJP', files: [f] };
  }
  if (existsSync(BUNDLED_REGULAR)) {
    const bold = existsSync(BUNDLED_BOLD) ? BUNDLED_BOLD : BUNDLED_REGULAR;
    return {
      fonts: { NotoSansJP: { normal: BUNDLED_REGULAR, bold, italics: BUNDLED_REGULAR, bolditalics: bold } },
      defaultFont: 'NotoSansJP',
      files: [BUNDLED_REGULAR, bold],
    };
  }
  const require = createRequire(import.meta.url);
  const robotoDir = resolve(dirname(require.resolve('pdfmake/package.json')), 'build/fonts/Roboto');
  const f = (name: string) => resolve(robotoDir, name);
  const files = ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Italic.ttf', 'Roboto-MediumItalic.ttf'].map(f);
  return {
    fonts: { Roboto: { normal: files[0]!, bold: files[1]!, italics: files[2]!, bolditalics: files[3]! } },
    defaultFont: 'Roboto',
    files,
  };
}

let configured: { defaultFont: string } | null = null;

function configure(): { defaultFont: string } {
  if (configured) return configured;
  const { fonts, defaultFont, files } = resolveFonts();
  pdfmake.setFonts(fonts);
  // 外部 URL の取得は禁止。ローカルファイルはフォントと templates/ 配下だけ許可する。
  const templatesDir = resolve(here, '../../../templates');
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy((p) => files.includes(resolve(p)) || resolve(p).startsWith(templatesDir));
  configured = { defaultFont };
  return configured;
}

/**
 * pdfmake の docDefinition から PDF を作って Buffer で返す。日本語フォントを既定にする。
 * 例: const pdf = await renderPdf({ content: [{ text: '御見積書', fontSize: 18 }] });
 * 保存は services/documentService.ts の saveDocument() で行う。
 */
export async function renderPdf(docDefinition: TDocumentDefinitions): Promise<Buffer> {
  const { defaultFont } = configure();
  const def: TDocumentDefinitions = {
    pageSize: 'A4',
    ...docDefinition,
    defaultStyle: { font: defaultFont, fontSize: 10, ...docDefinition.defaultStyle },
  };
  return pdfmake.createPdf(def).getBuffer();
}
