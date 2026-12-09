/**
 * 作業指示書（PDF・A4縦）。項目は docs/design/07_帳票設計.md §2（現行の作業指示書.xlsx の項目＋作業指示番号・種別・工程予約一覧）。
 */
import type { Content, TableCell } from 'pdfmake/interfaces.js';
import { renderPdf } from './base.js';

export interface WorkOrderPdfData {
  workOrderNo: string;
  kind: string;
  orderNo: string;
  issueDate: string;
  salesUserName: string | null;
  productionUserName: string | null;
  customerName: string;
  caseTitle: string;
  instructedQuantity: number;
  paperName: string | null;
  finishedSize: string | null;
  printSpec: string | null;
  processings: string[];
  processingInstruction: string | null;
  dataFileName: string | null;
  confirmedDueDate: string;
  deliveryAddressName: string | null;
  handoverDate: string | null;
  goodQuantityTotal: number;
  defectQuantityTotal: number;
  shortageAction: string | null;
  splitInstruction: string | null;
  note: string | null;
  /** 実績が1件以上あるか（未入力なら良品数・不良数を空欄にする） */
  hasResults: boolean;
  reservations: { equipmentName: string; processType: string; plannedStart: string; plannedEnd: string; status: string }[];
}

const KIND_LABEL: Record<string, string> = { NORMAL: '通常', REPRINT: '刷り直し', REMAINDER: '残数' };
const SHORTAGE_LABEL: Record<string, string> = { REPRINT: '刷り直し', SPLIT: '分納' };

const v = (x: string | number | null | undefined): string => (x === null || x === undefined ? '' : String(x));

/** ISO 日時 → 日本時間の「YYYY-MM-DD HH:mm」 */
function jst(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 9 * 3600 * 1000);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

export async function buildWorkOrderPdf(d: WorkOrderPdfData): Promise<Buffer> {
  const rows: [string, string][] = [
    ['作業指示番号', d.workOrderNo],
    ['種別', KIND_LABEL[d.kind] ?? d.kind],
    ['受注番号', d.orderNo],
    ['発行日', d.issueDate],
    ['営業担当', v(d.salesUserName)],
    ['制作担当', v(d.productionUserName)],
    ['顧客名', d.customerName],
    ['商品名', d.caseTitle],
    ['指示部数', d.instructedQuantity.toLocaleString('ja-JP')],
    ['用紙', v(d.paperName)],
    ['仕上がりサイズ', v(d.finishedSize)],
    ['印刷仕様', v(d.printSpec)],
    ['加工・外注指示', [d.processings.join('・'), v(d.processingInstruction)].filter(Boolean).join('\n')],
    ['入稿データ名', v(d.dataFileName)],
    ['確定納期', d.confirmedDueDate],
    ['納品先', v(d.deliveryAddressName)],
    ['引渡日', v(d.handoverDate)],
    ['良品数', d.hasResults ? d.goodQuantityTotal.toLocaleString('ja-JP') : ''],
    ['不良数', d.hasResults ? d.defectQuantityTotal.toLocaleString('ja-JP') : ''],
    ['不足時の対応', d.shortageAction ? (SHORTAGE_LABEL[d.shortageAction] ?? d.shortageAction) : ''],
    ['分納指示', v(d.splitInstruction)],
    ['備考', v(d.note)],
  ];
  const body: TableCell[][] = rows.map(([k, val]) => [{ text: k, bold: true, fillColor: '#eeeeee' }, { text: val }]);

  const reservationTable: Content =
    d.reservations.length === 0
      ? { text: '（工程予約なし）', margin: [0, 4, 0, 0] }
      : {
          table: {
            headerRows: 1,
            widths: ['*', 'auto', 'auto', 'auto', 'auto'],
            body: [
              ['設備', '工程', '開始', '終了', '状態'].map((t) => ({ text: t, bold: true, fillColor: '#eeeeee' })),
              ...d.reservations.map((r) => [r.equipmentName, r.processType, jst(r.plannedStart), jst(r.plannedEnd), r.status]),
            ],
          },
        };

  return renderPdf({
    info: { title: `作業指示書 ${d.workOrderNo}` },
    content: [
      { text: '作業指示書', fontSize: 18, bold: true, alignment: 'center', margin: [0, 0, 0, 12] },
      { table: { widths: [100, '*'], body } },
      { text: '工程予約', bold: true, margin: [0, 12, 0, 4] },
      reservationTable,
    ],
  });
}
