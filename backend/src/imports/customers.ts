/**
 * 台帳（受付台帳・受注台帳・出荷台帳など）の「顧客名」列から顧客を作る（CUSTOMERS_FROM_LEDGERS）。
 * 1行目の見出しが「顧客名」の列を使う。既にある顧客名（名寄せ後）は何もしない。
 */
import { cellText } from '../lib/xlsx.js';
import { checkCustomerName, NameIndex, normalizeName, type Importer, type PlannedRow } from './common.js';

export function customersImporter(customerCol: string): Importer {
  return {
    headers: null,
    async validate(db, rows, issues) {
      const index = new NameIndex(await db.customer.findMany({ select: { id: true, name: true } }));
      const newNames = new Set<string>();
      const plans: PlannedRow[] = [];
      for (const r of rows) {
        const name = cellText(r.get(customerCol));
        if (!name) {
          issues.error(r.row, customerCol, '顧客名が空です。');
          continue;
        }
        if (index.find(name) || newNames.has(normalizeName(name))) continue; // 既存・同じファイル内で作成済み
        checkCustomerName(index, newNames, name, r.row, customerCol, issues);
        plans.push({
          row: r.row,
          async execute(tx, ctx) {
            await ctx.customerId(tx, name);
          },
        });
      }
      return plans;
    },
  };
}
