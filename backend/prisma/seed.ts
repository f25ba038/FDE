import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'node:url';

/** 開発用の初期データ（03_アーキテクチャ.md §7）。パスワードはすべて password123 */
export async function seed(prisma: PrismaClient): Promise<void> {
  const passwordHash = await bcrypt.hash('password123', 10);

  await prisma.companySetting.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1, companyName: '株式会社サンプル印刷', defaultQuoteValidDays: 30, defaultTaxRate: 10 },
  });

  const customer = await prisma.customer.upsert({
    where: { customerCode: 'C00001' },
    update: {},
    create: {
      customerCode: 'C00001',
      name: '株式会社サンプル商事',
      nameKana: 'サンプルショウジ',
      email: 'order@sample-shoji.example.com',
      contactName: '購買 花子',
    },
  });
  const existingAddress = await prisma.deliveryAddress.findFirst({ where: { customerId: customer.id } });
  if (!existingAddress) {
    await prisma.deliveryAddress.create({
      data: { customerId: customer.id, name: '本社 総務部', isDefault: true },
    });
  }

  const users = [
    { email: 'admin@example.com', name: '管理 一郎', role: 'ADMIN', canApproveDiscount: true },
    { email: 'sales@example.com', name: '営業 太郎', role: 'SALES', canApproveDiscount: false },
    { email: 'production@example.com', name: '制作 次郎', role: 'PRODUCTION', canApproveDiscount: false },
    { email: 'accounting@example.com', name: '経理 三郎', role: 'ACCOUNTING', canApproveDiscount: false },
    { email: 'shipping@example.com', name: '出荷 四郎', role: 'SHIPPING', canApproveDiscount: false },
    { email: 'customer@example.com', name: '購買 花子', role: 'CUSTOMER', canApproveDiscount: false, customerId: customer.id },
  ];
  for (const u of users) {
    await prisma.user.upsert({ where: { email: u.email }, update: {}, create: { ...u, passwordHash } });
  }

  const productTypes = [
    ['FLYER', 'チラシ'],
    ['PAMPHLET', 'パンフレット'],
    ['BUSINESS_CARD', '名刺'],
    ['BOOKLET', '冊子'],
    ['POSTER', 'ポスター'],
    ['ENVELOPE', '封筒'],
  ];
  for (const [i, [code, name]] of productTypes.entries()) {
    await prisma.productType.upsert({ where: { code }, update: {}, create: { code, name, sortOrder: i + 1 } });
  }

  const items = [
    { itemCode: 'PRT-001', category: 'PRINT', name: 'オフセット印刷 4色/4色', unit: '枚', price: 5, cost: 3 },
    { itemCode: 'PAP-001', category: 'PAPER', name: 'コート紙 90kg', spec: 'A4', unit: '枚', price: 3, cost: 2 },
    { itemCode: 'PLT-001', category: 'PLATE', name: 'CTP 製版', unit: '版', price: 3000, cost: 1500 },
    { itemCode: 'PRC-001', category: 'PROCESSING', name: '二つ折り', unit: '部', price: 2, cost: 1 },
    { itemCode: 'SHP-001', category: 'SHIPPING', name: '配送料', unit: '式', price: 1500, cost: 1000 },
  ];
  for (const { price, cost, ...item } of items) {
    const created = await prisma.item.upsert({ where: { itemCode: item.itemCode }, update: {}, create: item });
    await prisma.itemPrice.upsert({
      where: { itemId_effectiveFrom: { itemId: created.id, effectiveFrom: '2026-04-01' } },
      update: {},
      create: { itemId: created.id, effectiveFrom: '2026-04-01', unitPrice: price, unitCost: cost },
    });
  }

  const equipments = [
    { code: 'PREPRESS-01', name: '製版機', processType: 'PREPRESS', allowsOverlap: false },
    { code: 'PRESS-01', name: 'オフセット印刷機1号機', processType: 'PRINT', allowsOverlap: false },
    { code: 'CUT-01', name: '断裁機', processType: 'PROCESSING', allowsOverlap: false },
    { code: 'OUT-01', name: '○○製本（外注）', processType: 'OUTSOURCE', allowsOverlap: true },
  ];
  for (const [i, e] of equipments.entries()) {
    await prisma.equipment.upsert({ where: { code: e.code }, update: {}, create: { ...e, sortOrder: i + 1 } });
  }
}

// `tsx prisma/seed.ts` で直接実行されたとき
const entry = process.argv[1]?.replace(/\\/g, '/') ?? '';
if (entry.endsWith('prisma/seed.ts') && fileURLToPath(import.meta.url).replace(/\\/g, '/').endsWith(entry.split('/').slice(-2).join('/'))) {
  const prisma = new PrismaClient();
  seed(prisma)
    .then(() => console.log('seed: done'))
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
