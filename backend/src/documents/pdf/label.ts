import { renderPdf } from './base.js';

export interface LabelData {
  shipmentNo: string;
  shipmentDate: string;
  splitNo: number;
  orderNo: string;
  caseTitle: string;
  quantity: number;
  to: { name: string; postalCode?: string | null; address?: string | null; phone?: string | null; contactName?: string | null };
  from: { name: string; postalCode?: string | null; address?: string | null; phone?: string | null };
  carrierName?: string | null;
  trackingNo?: string | null;
  note?: string | null;
}

/** 配送ラベル（A6 横・1枚）。お届け先・依頼主・品名・部数・出荷番号を印字する。 */
export async function renderShippingLabel(d: LabelData): Promise<Buffer> {
  const line = (s?: string | null) => (s ? s : '');
  return renderPdf({
    pageSize: 'A6',
    pageOrientation: 'landscape',
    pageMargins: [16, 16, 16, 16],
    info: { title: `配送ラベル ${d.shipmentNo}` },
    content: [
      { text: 'お届け先', fontSize: 8 },
      { text: line(d.to.postalCode ? `〒${d.to.postalCode}` : ''), fontSize: 10 },
      { text: line(d.to.address), fontSize: 11 },
      { text: `${d.to.name} 様`, fontSize: 14, bold: true, margin: [0, 2, 0, 0] },
      { text: d.to.contactName ? `ご担当：${d.to.contactName} 様` : '', fontSize: 9 },
      { text: d.to.phone ? `TEL ${d.to.phone}` : '', fontSize: 9, margin: [0, 0, 0, 6] },
      {
        table: {
          widths: ['auto', '*'],
          body: [
            ['品名', `${d.caseTitle}（${d.orderNo}）`],
            ['部数', `${d.quantity.toLocaleString('ja-JP')} 部（第${d.splitNo}回）`],
            ['出荷番号', `${d.shipmentNo}　出荷日 ${d.shipmentDate}`],
            ['配送業者', `${line(d.carrierName)}${d.trackingNo ? `　伝票番号 ${d.trackingNo}` : ''}`],
          ],
        },
        fontSize: 9,
      },
      { text: d.note ? `備考：${d.note}` : '', fontSize: 8, margin: [0, 4, 0, 0] },
      {
        text: `ご依頼主：${d.from.name}${d.from.postalCode ? `　〒${d.from.postalCode}` : ''} ${line(d.from.address)}${d.from.phone ? `　TEL ${d.from.phone}` : ''}`,
        fontSize: 8,
        margin: [0, 6, 0, 0],
      },
    ],
  });
}
