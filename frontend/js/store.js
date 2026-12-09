/* PrintLink — データと業務ルール（バックエンドができるまでの代わり）
 * 状態は localStorage に保存する。API サーバーができたら、この層を API 呼び出しに置き換える。
 */
window.PL = window.PL || {};
(function (PL) {
  'use strict';
  const KEY = 'printlink-demo-v1';
  const ROLE_KEY = 'printlink-role';

  /* ---------- 汎用ヘルパー ---------- */
  const pad = n => String(n).padStart(2, '0');
  const toISO = dt => dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate());
  const parse = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
  const today = () => toISO(new Date());
  const addDays = (iso, n) => { const d = parse(iso); d.setDate(d.getDate() + n); return toISO(d); };
  const rel = n => addDays(today(), n);
  const diffDays = (a, b) => Math.round((parse(b) - parse(a)) / 86400000); // b - a
  const maxDate = (a, b) => (a > b ? a : b);
  const nowStamp = () => { const d = new Date(); return toISO(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const yen = n => '¥' + Math.round(n || 0).toLocaleString('ja-JP');
  const num = n => (Number(n) || 0).toLocaleString('ja-JP');
  const fmtDate = iso => {
    if (!iso) return '—';
    const d = parse(iso.slice(0, 10));
    return `${d.getMonth() + 1}/${d.getDate()}(${'日月火水木金土'[d.getDay()]})`;
  };
  const fmtDateLong = iso => {
    if (!iso) return '—';
    const d = parse(iso.slice(0, 10));
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  };
  const isWeekend = iso => [0, 6].includes(parse(iso).getDay());
  PL.h = { pad, toISO, today, addDays, rel, diffDays, nowStamp, esc, yen, num, fmtDate, fmtDateLong, maxDate, isWeekend };

  /* ---------- 定数 ---------- */
  const STATUSES = ['受付', '納期確認中', '見積作成中', '承認待ち', '見積送付済', '受注済', '製造中', '出荷待ち', '分納中', '出荷済', '完了', '失注'];
  const STAGES = [
    { name: '受付', statuses: ['受付', '納期確認中'] },
    { name: '見積', statuses: ['見積作成中', '承認待ち', '見積送付済'] },
    { name: '受注', statuses: ['受注済'] },
    { name: '製造', statuses: ['製造中'] },
    { name: '出荷', statuses: ['出荷待ち', '分納中', '出荷済'] },
    { name: '納品', statuses: ['完了'] },
  ];
  const PORTAL_STATUS = {
    '受付': '見積準備中', '納期確認中': '見積準備中', '見積作成中': '見積準備中', '承認待ち': '見積準備中',
    '見積送付済': 'お見積りのご確認待ち', '受注済': '製造準備中', '製造中': '製造中', '出荷待ち': '出荷準備中',
    '分納中': '一部お届け済み', '出荷済': 'お届け済み', '完了': 'お届け済み', '失注': '終了',
  };
  const DEPTS = ['営業', '制作', '経理', '出荷'];
  const CARRIERS = ['宅配便', '路線便', '自社便', '顧客引取'];
  const DETAIL_FIELDS = {
    customerName: '顧客名', orderNo: '受注番号', shipNo: '出荷番号', productName: '商品名', spec: '仕様',
    orderQty: '受注部数', thisQty: '今回納品数', prevTotal: '前回までの累計納品数', remaining: '残数',
    deliveryDate: '納品日', nextDate: '次回予定日', carrier: '配送業者', tracking: '追跡番号', note: '備考',
  };
  // 納品明細.xlsx（標準）の列順
  const DEFAULT_TEMPLATE = ['orderNo', 'productName', 'spec', 'orderQty', 'thisQty', 'prevTotal', 'remaining', 'deliveryDate', 'nextDate', 'note']
    .map(key => ({ key, label: DETAIL_FIELDS[key] }));
  const SHIP_LEAD_DAYS = 1; // 最終工程の翌日に出荷・納品できる前提（仮定）
  PL.C = { STATUSES, STAGES, PORTAL_STATUS, DEPTS, CARRIERS, DETAIL_FIELDS, DEFAULT_TEMPLATE, SHIP_LEAD_DAYS };

  /* ---------- 初期データ ---------- */
  const PRICE_ITEMS = [
    ['PAP-01', '用紙', '上質紙', '70kg A判', '1,000枚', 2800],
    ['PAP-02', '用紙', 'コート紙', '90kg A判', '1,000枚', 3600],
    ['PAP-03', '用紙', 'マットコート紙', '110kg A判', '1,000枚', 4500],
    ['PAP-04', '用紙', 'ケント紙', '220kg', '100枚', 3200],
    ['PLT-01', '製版', 'CTP刷版', '菊全', '版', 3000],
    ['PRT-01', '印刷', 'オフセット印刷', '4色 片面', '1,000通し', 4000],
    ['PRT-02', '印刷', 'オフセット印刷', '4色 両面', '1,000通し', 7500],
    ['PRT-03', '印刷', 'デジタル印刷', 'カラー 片面', '枚', 25],
    ['FIN-01', '加工', '断裁', '', '式', 5000],
    ['FIN-02', '加工', '折り', '二つ折り・三つ折り', '1,000部', 2500],
    ['FIN-03', '加工', '中綴じ製本', '', '部', 30],
    ['OUT-01', '外注', 'PP加工', 'グロス', '1,000枚', 12000],
    ['OUT-02', '外注', '箔押し', '', '式', 30000],
    ['ETC-01', 'その他', 'データチェック', '入稿データの確認', '式', 3000],
  ].map(([code, category, name, spec, unit, unitPrice]) => ({ code, category, name, spec, unit, unitPrice, startDate: '2026-04-01', note: '' }));

  function line(code, qty) {
    const p = PRICE_ITEMS.find(x => x.code === code);
    return { code, name: p.name, spec: p.spec, qty, unit: p.unit, unitPrice: p.unitPrice };
  }

  function seed() {
    const T = rel;
    const s = {
      version: 1,
      counters: { case: 10, receipt: 10, quote: 8, order: 6, ship: 3, res: 0, cust: 4 },
      users: [
        { id: 'admin', name: '管理者', dept: '管理' },
        { id: 'sato', name: '佐藤', dept: '営業' },
        { id: 'takahashi', name: '高橋', dept: '営業' },
        { id: 'suzuki', name: '鈴木', dept: '制作' },
        { id: 'tanaka', name: '田中', dept: '経理' },
        { id: 'ito', name: '伊藤', dept: '出荷' },
        { id: 'cust-C001', name: '青葉出版 山本様', dept: '顧客', customerCode: 'C001' },
        { id: 'cust-C004', name: 'カフェ ひだまり 加藤様', dept: '顧客', customerCode: 'C004' },
      ],
      customers: [
        { code: 'C001', name: '青葉出版株式会社', contact: '山本 様', email: 'yamamoto@aoba.example', tel: '03-0000-1111', address: '東京都千代田区○○1-2-3', note: '定期刊行誌あり。納品明細は指定書式。' },
        { code: 'C002', name: '株式会社みなと商事', contact: '小林 様', email: 'kobayashi@minato.example', tel: '045-000-2222', address: '神奈川県横浜市○○4-5-6', note: '' },
        { code: 'C003', name: '学校法人さくら学園', contact: '中村 様', email: 'nakamura@sakura.example', tel: '048-000-3333', address: '埼玉県さいたま市○○7-8', note: '' },
        { code: 'C004', name: 'カフェ ひだまり', contact: '加藤 様', email: 'kato@hidamari.example', tel: '03-0000-4444', address: '東京都世田谷区○○9-1', note: '顧客向けページから依頼' },
      ],
      priceItems: PRICE_ITEMS,
      equipment: [
        { id: 'OF1', name: 'オフセット印刷機 1号', kind: '印刷', capacity: 1 },
        { id: 'OF2', name: 'オフセット印刷機 2号', kind: '印刷', capacity: 1 },
        { id: 'DG1', name: 'デジタル印刷機', kind: '印刷', capacity: 1 },
        { id: 'CUT', name: '断裁機', kind: '加工', capacity: 1 },
        { id: 'FLD', name: '折り機', kind: '加工', capacity: 1 },
        { id: 'BND', name: '中綴じ製本機', kind: '加工', capacity: 1 },
        { id: 'EXT', name: '外注（PP加工・箔押し）', kind: '外注', capacity: 3 },
      ],
      templates: {
        C001: [
          { key: 'deliveryDate', label: '納品日' }, { key: 'orderNo', label: '御社注文番号' }, { key: 'productName', label: '品名' },
          { key: 'thisQty', label: '納品数' }, { key: 'prevTotal', label: '既納数' }, { key: 'remaining', label: '未納数' },
          { key: 'nextDate', label: '次回納品予定' }, { key: 'note', label: '摘要' },
        ],
        C002: [
          { key: 'orderNo', label: '受注No' }, { key: 'productName', label: '商品' }, { key: 'orderQty', label: '発注数' },
          { key: 'thisQty', label: '今回' }, { key: 'prevTotal', label: '既納品累計' }, { key: 'remaining', label: '残' },
          { key: 'deliveryDate', label: '納品日' }, { key: 'tracking', label: '問合せ番号' },
        ],
      },
      cases: [],
      reservations: [],
    };

    const mk = o => Object.assign({
      receiptNo: '', quoteNo: '', orderNo: '', source: '営業受付', salesRep: '佐藤', prodRep: '',
      size: '', printSpec: '', finishing: '', desiredDue: '', answeredDue: '', confirmedDue: '', dueNote: '',
      dataFile: '', deliveryTo: '', notes: '', quote: null, production: [], shipments: [], split: null,
      splitRequested: false, handedOff: false, log: [], copiedFrom: '',
    }, o);
    const q = (lines, opt = {}) => Object.assign({
      lines, discount: 0, taxRate: 10, issueDate: '', validUntil: '', remarks: '', expired: false,
      approval: { status: 'none', approver: '', date: '', comment: '' },
    }, opt);
    const res = (caseId, equipId, start, end, state, note = '') => s.reservations.push({ id: 'RV' + (++s.counters.res), caseId, equipId, start, end, state, note });
    const L = (at, by, text) => ({ at, by, text });

    s.cases.push(mk({
      id: 'A-0001', receiptNo: 'R-0001', quoteNo: 'Q-0001', orderNo: 'J-0001', customerCode: 'C001', receivedAt: T(-14),
      productName: '会社案内パンフレット', qty: 2000, paper: 'コート紙 90kg', size: 'A4（16ページ）', printSpec: 'オフセット 4色/両面',
      finishing: '中綴じ製本・断裁', desiredDue: T(6), answeredDue: T(6), confirmedDue: T(6), prodRep: '鈴木',
      dataFile: 'aoba_company_2026.pdf', deliveryTo: '青葉出版株式会社 本社', status: '製造中',
      quote: q([line('PAP-02', 9), line('PLT-01', 8), line('PRT-02', 9), line('FIN-03', 2000), line('FIN-01', 1)], { issueDate: T(-12), validUntil: T(2) }),
      production: [{ at: T(-1) + ' 17:10', by: '鈴木', good: 1200, defect: 30, note: '1日目' }],
      log: [L(T(-14) + ' 10:02', '佐藤', '受付登録'), L(T(-13) + ' 15:20', '鈴木', '工程を仮押さえし、納期を回答'), L(T(-12) + ' 11:00', '佐藤', '見積書を発行・送付'), L(T(-8) + ' 09:30', '佐藤', '受注登録（工程を確定）'), L(T(-1) + ' 17:10', '鈴木', '製造実績：良品 1,200 / 不良 30')],
    }));
    res('A-0001', 'OF1', T(-2), T(0), '確定'); res('A-0001', 'BND', T(1), T(2), '確定'); res('A-0001', 'CUT', T(3), T(3), '確定');

    s.cases.push(mk({
      id: 'A-0002', receiptNo: 'R-0002', quoteNo: 'Q-0002', customerCode: 'C002', receivedAt: T(-5), salesRep: '高橋',
      productName: '新商品チラシ', qty: 10000, paper: 'コート紙 90kg', size: 'A4', printSpec: 'オフセット 4色/両面', finishing: '断裁',
      desiredDue: T(8), answeredDue: T(8), status: '見積送付済', deliveryTo: '株式会社みなと商事 物流センター',
      quote: q([line('PAP-02', 11), line('PLT-01', 8), line('PRT-02', 11), line('FIN-01', 1)], { issueDate: T(-3), validUntil: T(11) }),
      log: [L(T(-5) + ' 09:40', '高橋', '受付登録'), L(T(-4) + ' 13:00', '鈴木', '工程を仮押さえし、納期を回答'), L(T(-3) + ' 16:10', '高橋', '見積書を発行・送付')],
    }));
    res('A-0002', 'OF2', T(4), T(5), '仮押さえ'); res('A-0002', 'CUT', T(7), T(7), '仮押さえ');

    s.cases.push(mk({
      id: 'A-0003', receiptNo: 'R-0003', quoteNo: 'Q-0003', customerCode: 'C003', receivedAt: T(-4),
      productName: 'オープンキャンパス案内', qty: 3000, paper: 'マットコート紙 110kg', size: 'A4 → 三つ折り', printSpec: 'オフセット 4色/両面',
      finishing: '三つ折り・断裁', desiredDue: T(12), answeredDue: T(11), status: '承認待ち', deliveryTo: '学校法人さくら学園 入試課',
      quote: q([line('PAP-03', 4), line('PLT-01', 8), line('PRT-02', 4), line('FIN-02', 3), line('FIN-01', 1)], {
        discount: 8000, remarks: '昨年度と同条件での値引きを希望', approval: { status: '依頼中', approver: '', date: '', comment: '', requestedBy: '佐藤', requestedAt: T(-1) + ' 18:00' },
      }),
      log: [L(T(-4) + ' 11:15', '佐藤', '受付登録'), L(T(-3) + ' 10:00', '鈴木', '工程を仮押さえし、納期を回答'), L(T(-1) + ' 18:00', '佐藤', '値引き承認を依頼（¥8,000）')],
    }));
    res('A-0003', 'OF1', T(7), T(8), '仮押さえ'); res('A-0003', 'FLD', T(9), T(9), '仮押さえ'); res('A-0003', 'CUT', T(10), T(10), '仮押さえ');

    s.cases.push(mk({
      id: 'A-0004', receiptNo: 'R-0004', quoteNo: 'Q-0004', orderNo: 'J-0004', customerCode: 'C001', receivedAt: T(-25),
      productName: '月刊あおば vol.12', qty: 5000, paper: '上質紙 70kg', size: 'B5（32ページ）', printSpec: 'オフセット 4色/両面',
      finishing: '中綴じ製本・断裁', desiredDue: T(-1), answeredDue: T(-1), confirmedDue: T(-1), prodRep: '鈴木', dataFile: 'aoba_vol12.pdf',
      deliveryTo: '青葉出版株式会社 倉庫', status: '分納中',
      quote: q([line('PAP-01', 22), line('PLT-01', 16), line('PRT-02', 22), line('FIN-03', 5000), line('FIN-01', 1)], { issueDate: T(-23), validUntil: T(-9) }),
      production: [{ at: T(-4) + ' 18:00', by: '鈴木', good: 3000, defect: 420, note: '紙詰まりで不良多発' }],
      shipments: [{ shipNo: 'S-0003', date: T(-1), qty: 3000, carrier: '路線便', tracking: '1234-5678-9012', detailSent: false, note: '' }],
      split: { firstQty: 3000, nextDate: T(4), agreedAt: T(-3) + ' 10:30', by: '佐藤' }, handedOff: true,
      log: [L(T(-25) + ' 10:00', '佐藤', '受付登録'), L(T(-21) + ' 09:00', '佐藤', '受注登録（工程を確定）'), L(T(-4) + ' 18:00', '鈴木', '製造実績：良品 3,000 / 不良 420'),
        L(T(-3) + ' 09:10', '鈴木', '部数不足のため分納を営業に相談'), L(T(-3) + ' 10:30', '佐藤', `分納を顧客と合意（先に 3,000部、残りは ${T(4)}）`),
        L(T(-3) + ' 11:00', '鈴木', '残数の製造を予約'), L(T(-1) + ' 15:00', '伊藤', '出荷登録 S-0003（3,000部）')],
    }));
    res('A-0004', 'OF2', T(-6), T(-5), '確定'); res('A-0004', 'BND', T(-4), T(-4), '確定');
    res('A-0004', 'OF2', T(1), T(2), '確定', '分納の残数'); res('A-0004', 'BND', T(3), T(3), '確定', '分納の残数');

    s.cases.push(mk({
      id: 'A-0005', receiptNo: 'R-0005', customerCode: 'C004', receivedAt: T(0), source: '顧客向けページ', salesRep: '高橋',
      productName: '店内ポスター', qty: 300, paper: 'ケント紙 220kg', size: 'B2', printSpec: 'デジタル カラー/片面', finishing: '断裁',
      desiredDue: T(14), status: '受付', deliveryTo: 'カフェ ひだまり', notes: '季節メニューの告知用',
      log: [L(T(0) + ' 08:45', '加藤 様（顧客）', '顧客向けページから見積依頼')],
    }));

    s.cases.push(mk({
      id: 'A-0006', receiptNo: 'R-0006', quoteNo: 'Q-0005', orderNo: 'J-0002', customerCode: 'C002', receivedAt: T(-45), salesRep: '高橋',
      productName: 'ショップカード', qty: 1000, paper: 'ケント紙 220kg', size: '91×55mm', printSpec: 'デジタル カラー/片面', finishing: '断裁',
      desiredDue: T(-35), answeredDue: T(-35), confirmedDue: T(-35), dataFile: 'minato_card.ai', deliveryTo: '株式会社みなと商事 本社', status: '完了',
      quote: q([line('PAP-04', 1), line('PRT-03', 100), line('FIN-01', 1)], { issueDate: T(-44), validUntil: T(-30) }),
      production: [{ at: T(-37) + ' 16:00', by: '鈴木', good: 1000, defect: 12, note: '' }], handedOff: true,
      shipments: [{ shipNo: 'S-0001', date: T(-36), qty: 1000, carrier: '宅配便', tracking: '5555-0000-1111', detailSent: true, note: '' }],
      log: [L(T(-45) + ' 10:00', '高橋', '受付登録'), L(T(-36) + ' 14:00', '伊藤', '出荷登録 S-0001（1,000部）'), L(T(-36) + ' 17:00', '高橋', '納品明細を送付（完了）')],
    }));

    s.cases.push(mk({
      id: 'A-0007', receiptNo: 'R-0007', quoteNo: 'Q-0006', orderNo: 'J-0003', customerCode: 'C001', receivedAt: T(-58),
      productName: '月刊あおば vol.11', qty: 5000, paper: '上質紙 70kg', size: 'B5（32ページ）', printSpec: 'オフセット 4色/両面',
      finishing: '中綴じ製本・断裁', desiredDue: T(-31), answeredDue: T(-31), confirmedDue: T(-31), prodRep: '鈴木', dataFile: 'aoba_vol11.pdf',
      deliveryTo: '青葉出版株式会社 倉庫', status: '完了',
      quote: q([line('PAP-01', 22), line('PLT-01', 16), line('PRT-02', 22), line('FIN-03', 5000), line('FIN-01', 1)], { issueDate: T(-56), validUntil: T(-42) }),
      production: [{ at: T(-33) + ' 18:00', by: '鈴木', good: 5000, defect: 85, note: '' }], handedOff: true,
      shipments: [{ shipNo: 'S-0002', date: T(-32), qty: 5000, carrier: '路線便', tracking: '9876-5432-1000', detailSent: true, note: '' }],
      log: [L(T(-58) + ' 10:00', '佐藤', '受付登録'), L(T(-32) + ' 15:00', '伊藤', '出荷登録 S-0002（5,000部）'), L(T(-32) + ' 17:30', '佐藤', '納品明細を送付（完了）')],
    }));

    s.cases.push(mk({
      id: 'A-0008', receiptNo: 'R-0008', quoteNo: 'Q-0007', customerCode: 'C003', receivedAt: T(-30),
      productName: '長3封筒（ロゴ入り）', qty: 5000, paper: 'クラフト 85g', size: '長3', printSpec: 'オフセット 1色/片面', finishing: '',
      desiredDue: T(-10), answeredDue: T(-12), status: '失注', deliveryTo: '学校法人さくら学園 総務課',
      quote: q([line('PLT-01', 1), line('PRT-01', 5)], { issueDate: T(-28), validUntil: T(-14) }),
      log: [L(T(-30) + ' 10:00', '佐藤', '受付登録'), L(T(-20) + ' 12:00', '佐藤', '失注（理由：他社に決定）。工程の仮押さえを解放')],
    }));
    res('A-0008', 'OF1', T(-16), T(-16), '解放');

    s.cases.push(mk({
      id: 'A-0009', receiptNo: 'R-0009', customerCode: 'C002', receivedAt: T(-1), salesRep: '高橋',
      productName: 'キャンペーンDM はがき', qty: 8000, paper: 'ケント紙 220kg', size: 'はがき', printSpec: 'オフセット 4色/両面',
      finishing: '断裁', desiredDue: T(9), status: '納期確認中', deliveryTo: '株式会社みなと商事 物流センター',
      log: [L(T(-1) + ' 14:00', '高橋', '受付登録'), L(T(-1) + ' 14:05', '高橋', '制作に納期確認を依頼')],
    }));

    s.cases.push(mk({
      id: 'A-0010', receiptNo: 'R-0010', quoteNo: 'Q-0008', orderNo: 'J-0006', customerCode: 'C003', receivedAt: T(-10),
      productName: '入学案内 冊子', qty: 1500, paper: 'コート紙 90kg', size: 'A4（24ページ）', printSpec: 'デジタル カラー/両面',
      finishing: '中綴じ製本・断裁', desiredDue: T(8), answeredDue: T(7), confirmedDue: T(7), prodRep: '鈴木', dataFile: 'sakura_guide.pdf',
      deliveryTo: '学校法人さくら学園 入試課', status: '受注済',
      quote: q([line('PAP-02', 19), line('PRT-03', 36000), line('FIN-03', 1500), line('FIN-01', 1)], { issueDate: T(-8), validUntil: T(6) }),
      log: [L(T(-10) + ' 10:00', '佐藤', '受付登録'), L(T(-8) + ' 10:00', '佐藤', '見積書を発行・送付'), L(T(-2) + ' 10:00', '佐藤', '受注登録（工程を確定）')],
    }));
    res('A-0010', 'DG1', T(2), T(3), '確定'); res('A-0010', 'BND', T(4), T(5), '確定'); res('A-0010', 'CUT', T(6), T(6), '確定');
    return s;
  }

  /* ---------- 永続化 ---------- */
  let state;
  function load() {
    try { state = JSON.parse(localStorage.getItem(KEY)); } catch (e) { state = null; }
    if (!state || state.version !== 1) { state = seed(); save(); }
    expireQuotes();
  }
  function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
  function reset() { state = seed(); save(); }

  /* ---------- 参照 ---------- */
  const S = PL.store = {
    load, save, reset,
    get state() { return state; },
    role() {
      const id = localStorage.getItem(ROLE_KEY) || 'sato';
      return state.users.find(u => u.id === id) || state.users[1];
    },
    setRole(id) { localStorage.setItem(ROLE_KEY, id); },
    getCase: id => state.cases.find(c => c.id === id),
    customer: code => state.customers.find(c => c.code === code) || { code, name: '（不明な顧客）' },
    equip: id => state.equipment.find(e => e.id === id) || { id, name: id },
    priceItem: code => state.priceItems.find(p => p.code === code),
    template: code => state.templates[code] || DEFAULT_TEMPLATE,
    casesOf: code => state.cases.filter(c => c.customerCode === code),
    resOf: (caseId, includeReleased = false) => state.reservations.filter(r => r.caseId === caseId && (includeReleased || r.state !== '解放')),
  };

  /* ---------- 計算 ---------- */
  S.calcQuote = qt => {
    const subtotal = qt.lines.reduce((a, l) => a + (Number(l.qty) || 0) * (Number(l.unitPrice) || 0), 0);
    const discount = Number(qt.discount) || 0;
    const net = subtotal - discount;
    const tax = Math.floor(net * (Number(qt.taxRate) || 0) / 100);
    return { subtotal, discount, net, tax, total: net + tax };
  };
  S.totals = c => {
    const good = c.production.reduce((a, p) => a + p.good, 0);
    const defect = c.production.reduce((a, p) => a + p.defect, 0);
    const shipped = c.shipments.reduce((a, s) => a + s.qty, 0);
    return { good, defect, shipped, shippable: Math.max(0, good - shipped), remaining: Math.max(0, c.qty - shipped), shortage: Math.max(0, c.qty - good) };
  };
  S.dueDate = c => c.confirmedDue || c.answeredDue || c.desiredDue;
  S.isOpen = c => !['完了', '失注'].includes(c.status);

  /** 次に対応する部署 */
  S.nextOwner = c => {
    const t = S.totals(c);
    switch (c.status) {
      case '受付': case '見積作成中': return '営業';
      case '納期確認中': case '受注済': return '制作';
      case '承認待ち': return '経理';
      case '見積送付済': return '顧客';
      case '製造中': return c.splitRequested && !c.split ? '営業' : '制作';
      case '出荷待ち': return '出荷';
      case '分納中': return t.shippable > 0 ? '出荷' : (c.shipments.some(s => !s.detailSent) ? '営業' : '制作');
      case '出荷済': return '営業';
      default: return '';
    }
  };
  S.nextAction = c => {
    const t = S.totals(c);
    switch (c.status) {
      case '受付': return '制作に納期確認を依頼';
      case '納期確認中': return '工程の空きを確認して仮押さえ・納期回答';
      case '見積作成中': return c.quote && c.quote.approval.status === '差し戻し' ? '差し戻された見積の修正' : '見積を作成して送付';
      case '承認待ち': return '値引きの承認';
      case '見積送付済': return c.quote && c.quote.expired ? '有効期限切れ（再見積が必要）' : '顧客の発注待ち';
      case '受注済': return '製造の開始（実績入力）';
      case '製造中': return c.splitRequested && !c.split ? '顧客と分納を調整' : (t.good >= c.qty ? '出荷へ引き渡し' : '製造実績の入力');
      case '出荷待ち': return '梱包・出荷登録';
      case '分納中': return t.shippable > 0 ? '残数の出荷登録' : (c.shipments.some(s => !s.detailSent) ? '納品明細の送付' : '残数の製造');
      case '出荷済': return '納品明細の送付';
      default: return '';
    }
  };

  /* ---------- 工程の予約 ---------- */
  function daysBetween(start, end) { const out = []; for (let d = start; d <= end; d = addDays(d, 1)) out.push(d); return out; }
  S.daysBetween = daysBetween;
  /** 指定期間で枠が足りない日を返す */
  S.conflicts = (equipId, start, end, ignoreCaseId) => {
    const eq = S.equip(equipId);
    return daysBetween(start, end).filter(day => state.reservations.filter(r =>
      r.equipId === equipId && r.state !== '解放' && r.caseId !== ignoreCaseId && r.start <= day && r.end >= day).length >= (eq.capacity || 1));
  };
  /** from 以降で days 日連続して空いている最初の開始日 */
  S.findFree = (equipId, days, from, ignoreCaseId) => {
    for (let i = 0; i < 365; i++) {
      const start = addDays(from, i), end = addDays(start, days - 1);
      if (S.conflicts(equipId, start, end, ignoreCaseId).length === 0) return { start, end };
    }
    return null;
  };
  /** 工程（設備 × 日数）を順番に並べて、最も早い予定と回答納期を出す。
   *  equipId が 'kind:印刷' のときは、同じ種類の設備から最も早く空くものを選ぶ。 */
  S.planSchedule = (steps, from, ignoreCaseId) => {
    let cursor = from; const plan = [];
    for (const st of steps) {
      const cands = st.equipId.startsWith('kind:') ? state.equipment.filter(e => e.kind === st.equipId.slice(5)).map(e => e.id) : [st.equipId];
      let best = null;
      for (const id of cands) {
        const f = S.findFree(id, st.days, cursor, ignoreCaseId);
        if (f && (!best || f.start < best.start)) best = { equipId: id, ...f };
      }
      if (!best) return null;
      plan.push(best); cursor = addDays(best.end, 1);
    }
    const lastEnd = plan.length ? plan[plan.length - 1].end : from;
    return { plan, due: addDays(lastEnd, SHIP_LEAD_DAYS) };
  };
  /** 仕様から工程のたたき台を作る */
  S.suggestSteps = c => {
    const steps = [];
    const sp = (c.printSpec || '') + ' ' + (c.finishing || '');
    const big = c.qty >= 5000;
    steps.push({ equipId: /デジタル/.test(sp) ? 'DG1' : 'kind:印刷', days: big ? 2 : 1 });
    if (/PP|箔/.test(sp)) steps.push({ equipId: 'EXT', days: 3 });
    if (/折/.test(sp)) steps.push({ equipId: 'FLD', days: 1 });
    if (/中綴/.test(sp)) steps.push({ equipId: 'BND', days: big ? 2 : 1 });
    if (/断裁/.test(sp) || steps.length === 1) steps.push({ equipId: 'CUT', days: 1 });
    return steps;
  };
  function addRes(caseId, p, st, note = '') {
    state.reservations.push({ id: 'RV' + (++state.counters.res), caseId, equipId: p.equipId, start: p.start, end: p.end, state: st, note });
  }
  function releaseAll(caseId) { S.resOf(caseId).forEach(r => { r.state = '解放'; }); }

  /** 有効期限切れの見積は仮押さえを解放する */
  function expireQuotes() {
    let changed = false;
    state.cases.forEach(c => {
      if (c.status === '見積送付済' && c.quote && !c.quote.expired && c.quote.validUntil && c.quote.validUntil < today()) {
        c.quote.expired = true;
        S.resOf(c.id).filter(r => r.state === '仮押さえ').forEach(r => { r.state = '解放'; });
        c.log.push({ at: nowStamp(), by: 'システム', text: '見積の有効期限が切れたため、工程の仮押さえを自動で解放' });
        changed = true;
      }
    });
    if (changed) save();
  }

  /* ---------- 帳票番号 ---------- */
  const nextNo = (key, prefix) => prefix + '-' + pad(++state.counters[key]).padStart(4, '0');

  /* ---------- 操作（各操作は記録を残す） ---------- */
  const who = () => { const u = S.role(); return u.dept === '顧客' ? `${u.name}（顧客）` : u.name; };
  const log = (c, text) => c.log.push({ at: nowStamp(), by: who(), text });
  const A = PL.actions = {};

  A.createCustomer = ({ name, contact, email, tel, address }) => {
    const code = 'C' + pad(++state.counters.cust).padStart(3, '0');
    state.customers.push({ code, name, contact: contact || '', email: email || '', tel: tel || '', address: address || '', note: '' });
    save(); return code;
  };
  A.updateCustomer = (code, patch) => { Object.assign(S.customer(code), patch); save(); };

  A.createCase = (data, { source = '営業受付', copiedFrom = '', quoteLines = null } = {}) => {
    const c = {
      id: nextNo('case', 'A'), receiptNo: nextNo('receipt', 'R'), quoteNo: '', orderNo: '', source, receivedAt: today(),
      customerCode: data.customerCode, salesRep: data.salesRep || '', prodRep: '',
      productName: data.productName, qty: Number(data.qty), paper: data.paper || '', size: data.size || '', printSpec: data.printSpec || '',
      finishing: data.finishing || '', desiredDue: data.desiredDue || '', answeredDue: '', confirmedDue: '', dueNote: '',
      dataFile: data.dataFile || '', deliveryTo: data.deliveryTo || '', notes: data.notes || '', status: '受付',
      quote: null, production: [], shipments: [], split: null, splitRequested: false, handedOff: false, log: [], copiedFrom,
    };
    if (quoteLines) {
      // 過去の明細を写す（単価は現在の単価表で引き直す）
      c.quote = {
        lines: quoteLines.map(l => { const p = S.priceItem(l.code); return Object.assign({}, l, p ? { unitPrice: p.unitPrice } : {}); }),
        discount: 0, taxRate: 10, issueDate: '', validUntil: '', remarks: '', expired: false, approval: { status: 'none', approver: '', date: '', comment: '' },
      };
    }
    state.cases.unshift(c);
    log(c, source === '顧客向けページ' ? '顧客向けページから見積依頼' + (copiedFrom ? `（${copiedFrom} の再注文）` : '') : '受付登録' + (copiedFrom ? `（${copiedFrom} を写して作成）` : ''));
    save(); return c;
  };
  A.updateCase = (c, patch, text) => { Object.assign(c, patch); if (text) log(c, text); save(); };

  A.requestDueCheck = c => { c.status = '納期確認中'; log(c, '制作に納期確認を依頼'); save(); };

  A.answerDue = (c, sched, note) => {
    releaseAll(c.id);
    sched.plan.forEach(p => addRes(c.id, p, '仮押さえ'));
    c.answeredDue = sched.due; c.dueNote = note || ''; c.prodRep = c.prodRep || S.role().name;
    const late = c.desiredDue && sched.due > c.desiredDue;
    c.status = '見積作成中';
    log(c, `工程を仮押さえし、納期を回答（${fmtDate(sched.due)}）` + (late ? ' ※希望納期に間に合わないため代替納期として提示' : ''));
    save();
  };

  A.saveQuote = (c, qt) => {
    const prev = c.quote;
    // 承認後に値引額が変わったら承認をやり直す
    if (prev && prev.approval.status === '承認' && Number(prev.discount) !== Number(qt.discount)) qt.approval = { status: 'none', approver: '', date: '', comment: '' };
    else qt.approval = prev ? prev.approval : { status: 'none', approver: '', date: '', comment: '' };
    qt.expired = false; qt.issueDate = prev ? prev.issueDate : '';
    c.quote = qt; if (!c.quoteNo) c.quoteNo = nextNo('quote', 'Q');
    save();
  };
  A.requestApproval = c => {
    c.quote.approval = { status: '依頼中', approver: '', date: '', comment: '', requestedBy: S.role().name, requestedAt: nowStamp() };
    c.status = '承認待ち'; log(c, `値引き承認を依頼（${yen(c.quote.discount)}）`); save();
  };
  A.approve = (c, comment) => {
    Object.assign(c.quote.approval, { status: '承認', approver: S.role().name, date: today(), comment });
    c.status = '見積作成中'; log(c, '値引きを承認' + (comment ? `：${comment}` : '')); save();
  };
  A.reject = (c, comment) => {
    Object.assign(c.quote.approval, { status: '差し戻し', approver: S.role().name, date: today(), comment });
    c.status = '見積作成中'; log(c, '値引きを差し戻し：' + comment); save();
  };
  A.sendQuote = c => {
    c.quote.issueDate = today(); c.quote.expired = false;
    c.status = '見積送付済'; log(c, `見積書を発行・送付（税込 ${yen(S.calcQuote(c.quote).total)}）`); save();
  };
  A.markLost = (c, reason) => { releaseAll(c.id); c.status = '失注'; log(c, `失注（理由：${reason || '未記入'}）。工程の仮押さえを解放`); save(); };

  /** 受注。見積時と部数・仕様が違うときは requote=true で納期確認からやり直す */
  A.registerOrder = (c, patch, requote) => {
    const changes = [];
    ['qty', 'printSpec', 'finishing', 'paper'].forEach(k => { if (patch[k] !== undefined && String(patch[k]) !== String(c[k])) changes.push(k); });
    Object.assign(c, patch);
    if (requote || c.quote.expired) {
      releaseAll(c.id); c.status = '納期確認中';
      log(c, c.quote.expired ? '有効期限切れの見積に発注があったため、納期を再確認' : `発注内容が見積と異なるため再見積（変更：${changes.join('・')}）。制作に納期を再確認`);
    } else {
      c.orderNo = nextNo('order', 'J'); c.confirmedDue = c.answeredDue;
      S.resOf(c.id).forEach(r => { r.state = '確定'; });
      c.status = '受注済'; log(c, `受注登録 ${c.orderNo}（工程を確定、確定納期 ${fmtDate(c.confirmedDue)}）`);
    }
    save();
  };

  A.recordProduction = (c, { good, defect, note }) => {
    c.production.push({ at: nowStamp(), by: S.role().name, good: Number(good) || 0, defect: Number(defect) || 0, note: note || '' });
    if (c.status === '受注済') c.status = '製造中';
    log(c, `製造実績：良品 ${num(good)} / 不良 ${num(defect)}`); save();
  };
  A.rework = (c, sched) => {
    sched.plan.forEach(p => addRes(c.id, p, '確定', '刷り直し'));
    const late = c.confirmedDue && sched.due > c.confirmedDue;
    log(c, `刷り直しの工程を予約（${sched.plan.map(p => S.equip(p.equipId).name + ' ' + fmtDate(p.start)).join('、')}）` + (late ? ' ※確定納期を超えます' : '')); save();
  };
  A.requestSplit = c => { c.splitRequested = true; log(c, '部数不足で納期に間に合わないため、分納を営業に相談'); save(); };
  A.agreeSplit = (c, firstQty, nextDate) => {
    c.split = { firstQty: Number(firstQty), nextDate, agreedAt: nowStamp(), by: S.role().name };
    c.splitRequested = false;
    if (c.status === '製造中') { c.status = '出荷待ち'; c.handedOff = true; }
    log(c, `分納を顧客と合意（先に ${num(firstQty)}部、残りは ${fmtDate(nextDate)}）`); save();
  };
  A.handoff = c => { c.handedOff = true; c.status = '出荷待ち'; log(c, '印刷物を出荷担当へ引き渡し'); save(); };
  A.scheduleRemaining = (c, sched) => {
    sched.plan.forEach(p => addRes(c.id, p, '確定', '分納の残数'));
    if (c.split) c.split.nextDate = sched.due;
    log(c, `分納の残数の製造を予約（次回予定 ${fmtDate(sched.due)}）`); save();
  };

  A.registerShipment = (c, { date, qty, carrier, tracking, note }) => {
    const shipNo = nextNo('ship', 'S');
    c.shipments.push({ shipNo, date, qty: Number(qty), carrier, tracking: tracking || '', detailSent: false, note: note || '' });
    const t = S.totals(c);
    c.status = t.remaining > 0 ? '分納中' : '出荷済';
    log(c, `出荷登録 ${shipNo}（${num(qty)}部${t.remaining > 0 ? `、残り ${num(t.remaining)}部` : ''}）`); save();
    return shipNo;
  };
  A.markDetailSent = (c, shipNo) => {
    const s = c.shipments.find(x => x.shipNo === shipNo); s.detailSent = true;
    let text = `納品明細を送付（${shipNo}）`;
    if (c.status === '出荷済' && c.shipments.every(x => x.detailSent)) { c.status = '完了'; text += '。案件完了'; }
    log(c, text); save();
  };

  /* ---------- 納品明細の行 ---------- */
  S.detailRow = (c, shipNo) => {
    const idx = c.shipments.findIndex(s => s.shipNo === shipNo);
    const sh = c.shipments[idx];
    const prevTotal = c.shipments.slice(0, idx).reduce((a, s) => a + s.qty, 0);
    const remaining = Math.max(0, c.qty - prevTotal - sh.qty);
    return {
      customerName: S.customer(c.customerCode).name, orderNo: c.orderNo, shipNo: sh.shipNo, productName: c.productName,
      spec: [c.size, c.paper, c.printSpec].filter(Boolean).join(' / '), orderQty: c.qty, thisQty: sh.qty, prevTotal, remaining,
      deliveryDate: sh.date, nextDate: remaining > 0 && c.split ? c.split.nextDate : '', carrier: sh.carrier, tracking: sh.tracking,
      note: remaining > 0 ? `分納（第${idx + 1}回）` : (idx > 0 ? `分納（第${idx + 1}回・最終）` : sh.note),
    };
  };

  /* ---------- 権限 ---------- */
  S.can = dept => { const u = S.role(); return u.dept === '管理' || u.dept === dept; };
})(window.PL);
