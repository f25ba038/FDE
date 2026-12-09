/**
 * 単価表.xlsx → items / item_prices（04_データベース設計 §5.2）
 * 品目コードが既にあれば品目を更新し、適用開始日の単価を追加（同じ日付があれば上書き）する。
 */
import { toBusinessDate } from '../lib/date.js';
import { cellDate, cellInt, cellText } from '../lib/xlsx.js';
import { ITEM_CATEGORY_MAP, type Importer, type PlannedRow } from './common.js';

export const itemsImporter: Importer = {
  headers: { A: '品目コード', B: '区分', C: '品目名', D: '仕様', E: '単位', F: '単価（税抜）', G: '適用開始日', H: '備考' },

  async validate(_db, rows, issues) {
    const plans: PlannedRow[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      const itemCode = cellText(r.get('A'));
      const categoryText = cellText(r.get('B'));
      const name = cellText(r.get('C'));
      const spec = cellText(r.get('D'));
      const unit = cellText(r.get('E'));
      const unitPrice = cellInt(r.get('F'));
      let effectiveFrom = cellDate(r.get('G'));
      const note = cellText(r.get('H'));

      if (!itemCode) issues.error(r.row, 'A', '品目コードが空です。');
      else if (itemCode.length > 30) issues.error(r.row, 'A', '品目コードは30文字以内にしてください。');
      let category = 'OTHER';
      if (categoryText) {
        const mapped = ITEM_CATEGORY_MAP[categoryText];
        if (mapped) category = mapped;
        else issues.warn(r.row, 'B', `区分「${categoryText}」は変換表にありません。OTHER として取り込みます。`);
      }
      if (!name) issues.error(r.row, 'C', '品目名が空です。');
      if (!unit) issues.error(r.row, 'E', '単位が空です。');
      if (unitPrice === null) issues.error(r.row, 'F', '単価が空です。');
      else if (unitPrice === undefined) issues.error(r.row, 'F', `単価が数値ではありません（「${cellText(r.get('F'))}」）。`);
      else if (unitPrice < 0) issues.error(r.row, 'F', '単価は 0 以上にしてください。');
      if (effectiveFrom === undefined) {
        issues.error(r.row, 'G', `適用開始日が日付ではありません（「${cellText(r.get('G'))}」）。`);
      } else if (effectiveFrom === null) {
        effectiveFrom = toBusinessDate();
        issues.warn(r.row, 'G', `適用開始日が空のため、今日（${effectiveFrom}）を適用開始日にします。`);
      }
      if (itemCode && effectiveFrom) {
        const key = `${itemCode}\u0000${effectiveFrom}`;
        if (seen.has(key)) issues.error(r.row, 'A', `品目コード「${itemCode}」・適用開始日 ${effectiveFrom} の行が重複しています。`);
        seen.add(key);
      }
      if (issues.hasError(r.row)) continue;

      const from = effectiveFrom as string;
      plans.push({
        row: r.row,
        async execute(tx) {
          const data = { category, name: name!, spec, unit: unit!, note };
          const item = await tx.item.upsert({
            where: { itemCode: itemCode! },
            update: { ...data, version: { increment: 1 } },
            create: { itemCode: itemCode!, ...data },
          });
          await tx.itemPrice.upsert({
            where: { itemId_effectiveFrom: { itemId: item.id, effectiveFrom: from } },
            update: { unitPrice: unitPrice! },
            create: { itemId: item.id, effectiveFrom: from, unitPrice: unitPrice! },
          });
        },
      });
    }
    return plans;
  },
};
