import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'node:url';

/** 開発用の初期データ（03_アーキテクチャ.md §7）。パスワードはすべて password123 */
export async function seed(prisma: PrismaClient): Promise<void> {
  const passwordHash = await bcrypt.hash('password123', 10);

  await prisma.companySetting.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      companyName: '株式会社サンプル印刷',
      invoiceRegistrationNo: 'T1234567890123', // ダミーの登録番号
      bankAccountText: 'サンプル銀行 本店営業部 普通 1234567 カ）サンプルインサツ',
      defaultQuoteValidDays: 30,
      defaultTaxRate: 10,
    },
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
  // シードで C00001 を使ったので、顧客コードの採番を 1 から進める
  await prisma.numberSequence.upsert({
    where: { sequenceKey_period: { sequenceKey: 'CUSTOMER', period: '-' } },
    update: {},
    create: { sequenceKey: 'CUSTOMER', period: '-', lastValue: 1 },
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
    { email: 'accounting@example.com', name: '経理 三郎', role: 'ACCOUNTING', canApproveDiscount: true },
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

  // 配送業者（段階2）
  const carriers = [
    { code: 'YAMATO', name: 'ヤマト運輸', trackingUrlTemplate: 'https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01={trackingNo}' },
    { code: 'SAGAWA', name: '佐川急便', trackingUrlTemplate: 'https://k2k.sagawa-exp.co.jp/p/web/okurijosearch.do?okurijoNo={trackingNo}' },
    { code: 'JP_POST', name: '日本郵便', trackingUrlTemplate: 'https://trackings.post.japanpost.jp/services/srv/search/?requestNo1={trackingNo}' },
    { code: 'OWN', name: '自社便', trackingUrlTemplate: null },
  ];
  for (const c of carriers) {
    await prisma.carrier.upsert({ where: { code: c.code }, update: {}, create: c });
  }

  // 入稿データ確認項目（段階2）
  if ((await prisma.checklistItem.count()) === 0) {
    const checklist = [
      ['文字化け', 'PDF を開き、全ページで文字化け・欠けがないか'],
      ['ずれ', '面付け・トンボに対して絵柄がずれていないか'],
      ['塗り足し（3mm）', '仕上がり線の外側に 3mm の塗り足しがあるか'],
      ['解像度（350dpi 以上）', '配置画像の実効解像度が 350dpi 以上か'],
      ['フォントのアウトライン化', 'フォントがアウトライン化または埋め込みされているか'],
      ['カラーモード（CMYK）', 'RGB が残っていないか'],
      ['仕上がりサイズ', '受注の仕上がりサイズと一致するか'],
      ['ページ数', '受注のページ数と一致するか'],
    ];
    await prisma.checklistItem.createMany({
      data: checklist.map(([name, description], i) => ({ name: name!, description, sortOrder: i + 1 })),
    });
  }

  // 納品明細の書式（標準。07_帳票設計.md §4）
  if ((await prisma.deliveryNoteFormat.count()) === 0) {
    await prisma.deliveryNoteFormat.create({
      data: {
        name: '標準',
        templatePath: 'standard.xlsx',
        headerCells: JSON.stringify({ customerName: 'B2', issuerName: 'E2' }),
        detailStartRow: 5,
        columnMap: JSON.stringify({
          orderNo: 'A',
          productName: 'B',
          spec: 'C',
          orderedQuantity: 'D',
          thisQuantity: 'E',
          previousTotal: 'F',
          remainingQuantity: 'G',
          shipmentDate: 'H',
          nextScheduledDate: 'I',
          note: 'J',
        }),
        isDefault: true,
      },
    });
  }

  // 勘定科目（08_会計設計.md §3）
  const accounts: [string, string, string, string][] = [
    ['1110', '現金', 'ASSET', 'DEBIT'],
    ['1120', '普通預金', 'ASSET', 'DEBIT'],
    ['1130', '売掛金', 'ASSET', 'DEBIT'],
    ['1150', '仮払消費税', 'ASSET', 'DEBIT'],
    ['2110', '買掛金', 'LIABILITY', 'CREDIT'],
    ['2130', '前受金', 'LIABILITY', 'CREDIT'],
    ['2150', '仮受消費税', 'LIABILITY', 'CREDIT'],
    ['4110', '売上高', 'REVENUE', 'CREDIT'],
    ['5110', '材料費', 'EXPENSE', 'DEBIT'],
    ['5120', '外注加工費', 'EXPENSE', 'DEBIT'],
    ['5130', '製版費', 'EXPENSE', 'DEBIT'],
    ['5140', '荷造運賃', 'EXPENSE', 'DEBIT'],
    ['5190', 'その他原価', 'EXPENSE', 'DEBIT'],
    ['6110', '支払手数料', 'EXPENSE', 'DEBIT'],
    ['7110', '雑収入', 'REVENUE', 'CREDIT'],
    ['7120', '雑損失', 'EXPENSE', 'DEBIT'],
  ];
  for (const [code, name, category, normalSide] of accounts) {
    await prisma.account.upsert({
      where: { code },
      update: {},
      create: { code, name, category, normalSide, isSystem: true },
    });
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
