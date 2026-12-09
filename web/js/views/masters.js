// マスタ：顧客台帳・品目と単価・利用者・その他マスタ・既存 Excel 取込
import { register, menu, reload, go } from '../app.js';
import { api } from '../api.js';
import {
  html, h, raw, table, modal, run, toast, formData, options, badge, yen, num, date, dateTime, today, ROLE_LABEL, errorText,
} from '../ui.js';

const G = 'マスタ';
menu('顧客台帳', '/customers', { group: G, order: 600 });
menu('品目・単価', '/items', { group: G, order: 610 });
menu('利用者管理', '/users', { roles: ['ADMIN'], group: G, order: 620 });
menu('その他マスタ', '/settings', { roles: ['ADMIN'], group: G, order: 630 });
menu('Excel 取込', '/imports', { roles: ['ADMIN'], group: G, order: 640 });

// ---------------------------------------------------------------- 区分の表示名
const ITEM_CATEGORY = { PRINT: '印刷', PAPER: '用紙', PLATE: '版', PROCESSING: '加工', OUTSOURCE: '外注', SHIPPING: '配送', OTHER: 'その他' };
const TAX_CATEGORY = { STANDARD_10: '10%', REDUCED_8: '軽減8%', EXEMPT: '非課税' };
const COST_TYPE = { PAPER: '用紙', INK: 'インキ', PLATE: '版', OUTSOURCE: '外注', SHIPPING: '配送', OTHER: 'その他' };
const PROCESS_TYPE = { PREPRESS: '製版', PRINT: '印刷', PROCESSING: '加工', OUTSOURCE: '外注' };
const ACCOUNT_CATEGORY = { ASSET: '資産', LIABILITY: '負債', EQUITY: '純資産', REVENUE: '収益', EXPENSE: '費用' };
const SIDE = { DEBIT: '借方', CREDIT: '貸方' };
const BILLING_MODE = { MONTHLY: '月締め', PER_SHIPMENT: '出荷ごと' };
const IMPORT_TYPE = { ITEMS: '品目・単価', CUSTOMERS_FROM_LEDGERS: '顧客（台帳から）', RECEPTIONS: '受付簿', ORDERS: '受注', SHIPMENTS: '出荷' };
const IMPORT_STATUS = { VALIDATED: '確認のみ', IMPORTED: '取込済み', FAILED: '失敗' };

const pairs = (map) => Object.entries(map).map(([id, name]) => ({ id, name }));
const yesNo = (b) => (b ? '○' : '');
const active = (b) => (b ? '使用中' : h`<span class="muted">停止</span>`);
const can = (me, ...roles) => roles.includes(me.role);

// ---------------------------------------------------------------- 汎用フォーム部品
/**
 * フォーム項目の定義から HTML を作る。
 * f = { name, label, type: text|number|date|email|password|select|checkbox|textarea|json, options:[{id,name}], required, disabled, hint, empty }
 */
function fieldsHtml(fields, v = {}) {
  return fields.map((f) => {
    const val = v[f.name];
    const dis = f.disabled ? raw('disabled') : '';
    const req = f.required ? raw('required') : '';
    const lbl = h`${f.label}${f.required ? ' *' : ''}${f.hint ? h` <span class="muted">${f.hint}</span>` : ''}`;
    if (f.type === 'checkbox') {
      return h`<label><input type="checkbox" name="${f.name}" ${(val ?? f.default) ? raw('checked') : ''} ${dis}> ${f.label}</label>`;
    }
    if (f.type === 'select') {
      return h`<label>${lbl}<select name="${f.name}" ${req} ${dis} ${f.numeric ? raw('data-type="number"') : ''}>
        ${f.required ? '' : h`<option value="">${f.empty ?? '（なし）'}</option>`}${options(f.options, val ?? f.default ?? '')}</select></label>`;
    }
    if (f.type === 'textarea' || f.type === 'json') {
      const text = f.type === 'json' && val && typeof val === 'object' ? JSON.stringify(val, null, 1) : (val ?? f.default ?? '');
      return h`<label>${lbl}<textarea name="${f.name}" ${req} ${dis} ${f.type === 'json' ? raw('data-json="1"') : ''}>${text}</textarea></label>`;
    }
    return h`<label>${lbl}<input type="${f.type || 'text'}" name="${f.name}" value="${val ?? f.default ?? ''}" ${req} ${dis}
      ${f.pattern ? h`pattern="${f.pattern}"` : ''} ${f.type === 'number' ? raw('step="1"') : ''}></label>`;
  });
}

/** formData に加えて、data-json の項目を JSON として読む */
function readForm(form) {
  const o = formData(form);
  for (const el of form.querySelectorAll('[data-json]')) {
    if (!el.name || el.disabled || o[el.name] === undefined) continue;
    try { o[el.name] = JSON.parse(o[el.name]); } catch { toast(`${el.name} は JSON の形式で入力してください。`, 'error'); throw new Error('json'); }
  }
  return o;
}

/**
 * 一覧＋追加＋編集の汎用部品。
 * cfg = { title, load:()=>rows, cols, fields, editFields?, toForm?(row), create?(body), update?(row, body), del?(row), toolbar?, note? }
 */
async function crud(el, cfg) {
  const rows = await cfg.load();
  const editCol = cfg.update || cfg.del
    ? [{ label: '', cls: 'right', get: (r) => h`${cfg.update ? h`<button class="btn small" data-edit="${rows.indexOf(r)}">編集</button>` : ''}
        ${cfg.del ? h` <button class="btn small danger" data-del="${rows.indexOf(r)}">削除</button>` : ''}` }]
    : [];
  el.innerHTML = html`<div class="toolbar"><h3 style="margin:0">${cfg.title}</h3><span class="spacer"></span>
      ${cfg.create ? h`<button class="btn primary" data-add>＋ 追加</button>` : ''}</div>
    ${cfg.note ? h`<p class="muted small">${cfg.note}</p>` : ''}
    ${table(rows, [...cfg.cols, ...editCol])}`;
  el.querySelector('[data-add]')?.addEventListener('click', () => {
    modal(`${cfg.title}を追加`, html`${fieldsHtml(cfg.fields, {})}`, async (form) => {
      await run(() => cfg.create(readForm(form)), '追加しました');
      reload();
    });
  });
  el.querySelectorAll('[data-edit]').forEach((b) => {
    b.onclick = () => {
      const r = rows[Number(b.dataset.edit)];
      modal(`${cfg.title}を編集`, html`${fieldsHtml(cfg.editFields || cfg.fields, cfg.toForm ? cfg.toForm(r) : r)}`, async (form) => {
        await run(() => cfg.update(r, readForm(form)), '保存しました');
        reload();
      });
    };
  });
  el.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = async () => {
      const r = rows[Number(b.dataset.del)];
      if (!confirm('削除しますか？')) return;
      await run(() => cfg.del(r), '削除しました');
      reload();
    };
  });
}

/** ページ送り */
function pager(res) {
  const pages = Math.max(1, Math.ceil(res.total / res.pageSize));
  return h`<div class="toolbar"><span class="muted">${res.total} 件（${res.page} / ${pages} ページ）</span><span class="spacer"></span>
    <button class="btn small" data-page="${res.page - 1}" ${res.page <= 1 ? raw('disabled') : ''}>前へ</button>
    <button class="btn small" data-page="${res.page + 1}" ${res.page >= pages ? raw('disabled') : ''}>次へ</button></div>`;
}
function bindPager(el, onPage) {
  el.querySelectorAll('[data-page]').forEach((b) => { b.onclick = () => onPage(Number(b.dataset.page)); });
}
const setQuery = (path, q) => {
  const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== '' && v !== false)).toString();
  go(path + (s ? '?' + s : ''));
};

// ================================================================ 顧客台帳
async function salesUsers() {
  return (await api.get('/users', { role: 'SALES' })).items;
}
async function noteFormats() {
  return api.get('/delivery-note-formats').catch(() => []);
}

function customerFields(me, salesList, formats, isNew) {
  const billingLocked = !can(me, 'ACCOUNTING', 'ADMIN');
  const bill = { disabled: billingLocked && !isNew, hint: billingLocked && !isNew ? '（経理・管理者のみ変更可）' : '' };
  return [
    { name: 'name', label: '顧客名', required: true },
    { name: 'nameKana', label: 'フリガナ' },
    { name: 'postalCode', label: '郵便番号', hint: '123-4567', pattern: '\\d{3}-\\d{4}' },
    { name: 'address', label: '住所' },
    { name: 'phone', label: '電話番号' },
    { name: 'email', label: 'メール', type: 'email' },
    { name: 'contactName', label: '担当者名' },
    { name: 'salesUserId', label: '担当営業', type: 'select', numeric: true, options: salesList },
    { name: 'billingMode', label: '請求方法', type: 'select', required: true, options: pairs(BILLING_MODE), default: 'MONTHLY', ...bill },
    { name: 'closingDay', label: '締め日', type: 'select', numeric: true, required: true, default: 31,
      options: [5, 10, 15, 20, 25, 31].map((d) => ({ id: d, name: d === 31 ? '月末' : `${d}日` })), ...bill },
    { name: 'paymentMonthOffset', label: '支払月', type: 'select', numeric: true, required: true, default: 1,
      options: [{ id: 0, name: '当月' }, { id: 1, name: '翌月' }, { id: 2, name: '翌々月' }], ...bill },
    { name: 'paymentDay', label: '支払日（31=月末）', type: 'number', required: true, default: 31, ...bill },
    { name: 'deliveryNoteFormatId', label: '納品明細の書式', type: 'select', numeric: true, options: formats, empty: '（標準）' },
    { name: 'note', label: '備考', type: 'textarea' },
    ...(isNew ? [] : [{ name: 'isActive', label: '取引中（外すと一覧に出なくなります）', type: 'checkbox' }]),
  ];
}

register('/customers', async ({ el, query, me }) => {
  const q = query.get('q') || '';
  const inc = query.get('includeInactive') === 'true';
  const page = Number(query.get('page') || 1);
  const res = await api.get('/customers', { q, includeInactive: inc, page, pageSize: 50 });
  const editable = can(me, 'SALES', 'ACCOUNTING', 'ADMIN');
  el.innerHTML = html`<h2>顧客台帳</h2>
    <form class="toolbar" id="search"><input name="q" value="${q}" placeholder="顧客名・フリガナ・コード・電話" style="max-width:280px">
      <label style="margin:0"><input type="checkbox" name="includeInactive" ${inc ? raw('checked') : ''}> 取引停止も表示</label>
      <button class="btn">検索</button><span class="spacer"></span>
      ${editable ? h`<button type="button" class="btn primary" id="add">＋ 顧客を登録</button>` : ''}</form>
    ${table(res.items, [
      { label: 'コード', get: (c) => h`<a href="#/customers/${c.id}">${c.customerCode}</a>` },
      { label: '顧客名', get: (c) => h`<a href="#/customers/${c.id}">${c.name}</a><div class="muted small">${c.nameKana}</div>` },
      { label: '電話', get: (c) => c.phone },
      { label: '担当者', get: (c) => c.contactName },
      { label: '担当営業', get: (c) => c.salesUserName },
      { label: '請求', get: (c) => `${BILLING_MODE[c.billingMode] ?? c.billingMode}・${c.closingDay === 31 ? '月末' : c.closingDay + '日'}締め` },
      { label: '状態', get: (c) => active(c.isActive) },
    ], '該当する顧客がありません')}
    ${pager(res)}`;
  const form = el.querySelector('#search');
  form.onsubmit = (ev) => { ev.preventDefault(); setQuery('/customers', { q: form.q.value, includeInactive: form.includeInactive.checked ? 'true' : '' }); };
  bindPager(el, (p) => setQuery('/customers', { q, includeInactive: inc ? 'true' : '', page: p }));
  el.querySelector('#add')?.addEventListener('click', async () => {
    const [sl, fm] = await Promise.all([salesUsers(), noteFormats()]);
    const fields = customerFields(me, sl, fm, true);
    modal('顧客を登録', html`${fieldsHtml(fields, { salesUserId: me.role === 'SALES' ? me.id : '' })}
      <h3>既定の届け先（任意）</h3>
      ${fieldsHtml([{ name: 'da_name', label: '届け先名' }, { name: 'da_postalCode', label: '郵便番号' }, { name: 'da_address', label: '住所' },
        { name: 'da_phone', label: '電話' }, { name: 'da_contactName', label: '受取担当者' }])}`, async (f) => {
      const o = readForm(f);
      const da = {};
      for (const k of Object.keys(o)) if (k.startsWith('da_')) { da[k.slice(3)] = o[k]; delete o[k]; }
      if (Object.keys(da).length) {
        if (!da.name) { toast('届け先名を入力してください。', 'error'); throw new Error('da'); }
        o.defaultDeliveryAddress = da;
      }
      const r = await run(() => api.post('/customers', o), '顧客を登録しました');
      for (const w of r.warnings || []) toast(w, 'error');
      go(`/customers/${r.customer.id}`);
    }, '登録');
  });
});

register('/customers/:id', async ({ el, params, me }) => {
  const id = params.id;
  const [c, hist, addrs] = await Promise.all([
    api.get(`/customers/${id}`),
    api.get(`/customers/${id}/history`),
    api.get(`/customers/${id}/delivery-addresses`),
  ]);
  const editable = can(me, 'SALES', 'ACCOUNTING', 'ADMIN');
  const addrEditable = can(me, 'SALES', 'ADMIN');
  const t = hist.totals;
  el.innerHTML = html`<p><a href="#/customers">← 顧客台帳</a></p>
    <div class="toolbar"><h2 style="margin:0">${c.name}</h2><span class="muted">${c.customerCode}</span>
      ${c.isActive ? '' : h`<span class="badge st-CANCELLED">取引停止</span>`}<span class="spacer"></span>
      ${editable ? h`<button class="btn" id="edit">編集</button>` : ''}</div>
    <div class="card"><h3 style="margin-top:0">基本情報</h3><dl class="props">
      <dt>フリガナ</dt><dd>${c.nameKana || '—'}</dd>
      <dt>住所</dt><dd>${c.postalCode ? '〒' + c.postalCode + ' ' : ''}${c.address || '—'}</dd>
      <dt>電話</dt><dd>${c.phone || '—'}</dd><dt>メール</dt><dd>${c.email || '—'}</dd>
      <dt>担当者</dt><dd>${c.contactName || '—'}</dd><dt>担当営業</dt><dd>${c.salesUserName || '—'}</dd>
      <dt>請求方法</dt><dd>${BILLING_MODE[c.billingMode] ?? c.billingMode}</dd>
      <dt>締め・支払</dt><dd>${c.closingDay === 31 ? '月末' : c.closingDay + '日'}締め・${['当月', '翌月', '翌々月'][c.paymentMonthOffset]}${c.paymentDay === 31 ? '末' : c.paymentDay + '日'}払い</dd>
      <dt>備考</dt><dd style="white-space:pre-wrap">${c.note || '—'}</dd></dl></div>
    <div class="grid" style="margin-bottom:16px">
      <div class="kpi"><div class="l">依頼件数</div><div class="v">${num(t.caseCount)}</div></div>
      <div class="kpi"><div class="l">受注件数</div><div class="v">${num(t.orderCount)}</div></div>
      <div class="kpi"><div class="l">受注金額（税抜）</div><div class="v">${yen(t.orderedAmount)}</div></div>
    </div>
    <div class="card"><h3 style="margin-top:0">依頼・取引の履歴</h3>
    ${table(hist.cases, [
      { label: '案件番号', get: (x) => h`<a href="#/cases/${x.id}">${x.caseNo}</a>` },
      { label: '受付日', get: (x) => date(x.receivedDate) },
      { label: '件名', get: (x) => x.title },
      { label: '数量', cls: 'num', get: (x) => num(x.quantity) },
      { label: '状態', get: (x) => badge(x.status) },
      { label: '見積', get: (x) => (x.latestQuoteNo ? h`${x.latestQuoteNo}<div class="muted small">${yen(x.latestQuoteTotal)}</div>` : '—') },
      { label: '受注番号', get: (x) => x.orderNo || '—' },
      { label: '納期', get: (x) => date(x.confirmedDueDate || x.answeredDueDate || x.requestedDueDate) },
      { label: '担当', get: (x) => x.salesUserName },
    ], '履歴はありません')}</div>
    <div class="card"><div class="toolbar"><h3 style="margin:0">届け先</h3><span class="spacer"></span>
      ${addrEditable ? h`<button class="btn small primary" id="addAddr">＋ 届け先を追加</button>` : ''}</div>
    ${table(addrs.items, [
      { label: '名称', get: (a) => h`${a.name}${a.isDefault ? h` <span class="badge">既定</span>` : ''}` },
      { label: '住所', get: (a) => `${a.postalCode ? '〒' + a.postalCode + ' ' : ''}${a.address ?? ''}` },
      { label: '電話', get: (a) => a.phone },
      { label: '受取担当', get: (a) => a.contactName },
      { label: '状態', get: (a) => active(a.isActive) },
      { label: '', cls: 'right', get: (a) => (addrEditable ? h`<button class="btn small" data-addr="${a.id}">編集</button>` : '') },
    ], '届け先は登録されていません')}</div>`;

  el.querySelector('#edit')?.addEventListener('click', async () => {
    const [sl, fm] = await Promise.all([salesUsers(), noteFormats()]);
    modal('顧客を編集', html`${fieldsHtml(customerFields(me, sl, fm, false), c)}`, async (f) => {
      await run(() => api.patch(`/customers/${id}`, { ...readForm(f), version: c.version }), '保存しました');
      reload();
    });
  });
  const addrFields = (isNew) => [
    { name: 'name', label: '届け先名', required: true }, { name: 'postalCode', label: '郵便番号' }, { name: 'address', label: '住所' },
    { name: 'phone', label: '電話' }, { name: 'contactName', label: '受取担当者' },
    { name: 'isDefault', label: '既定の届け先にする', type: 'checkbox' },
    { name: 'isActive', label: '使用中', type: 'checkbox', default: true },
  ];
  el.querySelector('#addAddr')?.addEventListener('click', () => {
    modal('届け先を追加', html`${fieldsHtml(addrFields(true))}`, async (f) => {
      await run(() => api.post(`/customers/${id}/delivery-addresses`, readForm(f)), '追加しました');
      reload();
    });
  });
  el.querySelectorAll('[data-addr]').forEach((b) => {
    b.onclick = () => {
      const a = addrs.items.find((x) => String(x.id) === b.dataset.addr);
      modal('届け先を編集', html`${fieldsHtml(addrFields(false), a)}`, async (f) => {
        await run(() => api.patch(`/delivery-addresses/${a.id}`, { ...readForm(f), version: a.version }), '保存しました');
        reload();
      });
    };
  });
});

// ================================================================ 品目・単価
const itemFields = (isNew) => [
  ...(isNew ? [{ name: 'itemCode', label: '品目コード', required: true }] : []),
  { name: 'category', label: '区分', type: 'select', required: true, options: pairs(ITEM_CATEGORY) },
  { name: 'name', label: '品目名', required: true },
  { name: 'spec', label: '仕様' },
  { name: 'unit', label: '単位', required: true, default: '枚' },
  { name: 'taxCategory', label: '税区分', type: 'select', required: true, options: pairs(TAX_CATEGORY), default: 'STANDARD_10' },
  { name: 'costType', label: '原価区分', type: 'select', options: pairs(COST_TYPE) },
  { name: 'note', label: '備考' },
  ...(isNew ? [] : [{ name: 'isActive', label: '使用中', type: 'checkbox' }]),
];
const priceFields = [
  { name: 'effectiveFrom', label: '適用開始日', type: 'date', required: true, default: today() },
  { name: 'unitPrice', label: '単価（円）', type: 'number', required: true },
  { name: 'unitCost', label: '原価（円）', type: 'number' },
  { name: 'note', label: 'メモ' },
];

register('/items', async ({ el, query, me }) => {
  const q = query.get('q') || '';
  const category = query.get('category') || '';
  const inc = query.get('includeInactive') === 'true';
  const res = await api.get('/items', { q, category, includeInactive: inc });
  const editable = can(me, 'ACCOUNTING', 'ADMIN');
  el.innerHTML = html`<h2>品目と単価表</h2>
    <form class="toolbar" id="search">
      <select name="category" style="max-width:140px"><option value="">（全区分）</option>${options(pairs(ITEM_CATEGORY), category)}</select>
      <input name="q" value="${q}" placeholder="品目名・コード" style="max-width:240px">
      <label style="margin:0"><input type="checkbox" name="includeInactive" ${inc ? raw('checked') : ''}> 停止中も表示</label>
      <button class="btn">検索</button><span class="spacer"></span>
      ${editable ? h`<button type="button" class="btn primary" id="add">＋ 品目を登録</button>` : ''}</form>
    ${table(res.items, [
      { label: 'コード', get: (i) => i.itemCode },
      { label: '区分', get: (i) => ITEM_CATEGORY[i.category] ?? i.category },
      { label: '品目名', get: (i) => h`${i.name}${i.spec ? h`<div class="muted small">${i.spec}</div>` : ''}` },
      { label: '単位', get: (i) => i.unit },
      { label: '現在の単価', cls: 'num', get: (i) => yen(i.currentUnitPrice) },
      { label: '原価', cls: 'num', get: (i) => yen(i.currentUnitCost) },
      { label: '税', get: (i) => TAX_CATEGORY[i.taxCategory] ?? i.taxCategory },
      { label: '状態', get: (i) => active(i.isActive) },
      { label: '', cls: 'right', get: (i) => h`<button class="btn small" data-price="${i.id}">単価履歴</button>
        ${editable ? h` <button class="btn small" data-edit="${i.id}">編集</button>` : ''}` },
    ], '該当する品目がありません')}`;
  const form = el.querySelector('#search');
  form.onsubmit = (ev) => {
    ev.preventDefault();
    setQuery('/items', { q: form.q.value, category: form.category.value, includeInactive: form.includeInactive.checked ? 'true' : '' });
  };
  el.querySelector('#add')?.addEventListener('click', () => {
    modal('品目を登録', html`${fieldsHtml(itemFields(true))}<h3>初期単価</h3>${fieldsHtml(priceFields.map((f) => ({ ...f, name: 'p_' + f.name })))}`, async (f) => {
      const o = readForm(f);
      const initialPrice = {};
      for (const k of Object.keys(o)) if (k.startsWith('p_')) { initialPrice[k.slice(2)] = o[k]; delete o[k]; }
      await run(() => api.post('/items', { ...o, initialPrice }), '品目を登録しました');
      reload();
    }, '登録');
  });
  el.querySelectorAll('[data-edit]').forEach((b) => {
    b.onclick = () => {
      const it = res.items.find((x) => String(x.id) === b.dataset.edit);
      modal(`品目を編集（${it.itemCode}）`, html`${fieldsHtml(itemFields(false), it)}`, async (f) => {
        await run(() => api.patch(`/items/${it.id}`, { ...readForm(f), version: it.version }), '保存しました');
        reload();
      });
    };
  });
  el.querySelectorAll('[data-price]').forEach((b) => {
    b.onclick = async () => {
      const it = res.items.find((x) => String(x.id) === b.dataset.price);
      const prices = (await run(() => api.get(`/items/${it.id}/prices`))).items;
      const hist = table(prices, [
        { label: '適用開始日', get: (p) => date(p.effectiveFrom) },
        { label: '単価', cls: 'num', get: (p) => yen(p.unitPrice) },
        { label: '原価', cls: 'num', get: (p) => yen(p.unitCost) },
        { label: 'メモ', get: (p) => p.note },
      ]);
      const content = html`${hist}${editable ? h`<h3>新しい単価を登録</h3>${fieldsHtml(priceFields)}` : ''}`;
      modal(`単価履歴：${it.name}`, content, editable ? async (f) => {
        await run(() => api.post(`/items/${it.id}/prices`, readForm(f)), '単価を登録しました');
        reload();
      } : null, '単価を登録');
    };
  });
});

// ================================================================ 利用者管理
register('/users', async ({ el }) => {
  const [users, customers] = await Promise.all([
    api.get('/users', { includeInactive: true }),
    api.get('/customers', { pageSize: 100, includeInactive: true }),
  ]);
  const custName = Object.fromEntries(customers.items.map((c) => [c.id, c.name]));
  const roleOpts = pairs(ROLE_LABEL);
  const custOpts = customers.items.map((c) => ({ id: c.id, name: `${c.customerCode} ${c.name}` }));
  const fixCustomer = (o) => { if (o.role !== 'CUSTOMER') o.customerId = null; return o; };
  const box = document.createElement('div');
  el.innerHTML = html`<h2>利用者管理</h2>`;
  el.appendChild(box);
  await crud(box, {
    title: '利用者',
    note: '顧客ロールの利用者は所属する顧客を選んでください。パスワードは8文字以上。',
    load: async () => users.items,
    cols: [
      { label: 'ID', get: (u) => u.id },
      { label: '氏名', get: (u) => u.name },
      { label: 'メール', get: (u) => u.email },
      { label: 'ロール', get: (u) => ROLE_LABEL[u.role] ?? u.role },
      { label: '顧客', get: (u) => (u.customerId ? custName[u.customerId] ?? u.customerId : '') },
      { label: '値引き承認', get: (u) => yesNo(u.canApproveDiscount) },
      { label: '状態', get: (u) => active(u.isActive) },
    ],
    fields: [
      { name: 'email', label: 'メールアドレス', type: 'email', required: true },
      { name: 'name', label: '氏名', required: true },
      { name: 'role', label: 'ロール', type: 'select', required: true, options: roleOpts, default: 'SALES' },
      { name: 'customerId', label: '顧客（顧客ロールのとき）', type: 'select', numeric: true, options: custOpts },
      { name: 'password', label: '初期パスワード', type: 'password', required: true },
      { name: 'canApproveDiscount', label: '値引きを承認できる', type: 'checkbox' },
    ],
    editFields: [
      { name: 'name', label: '氏名', required: true },
      { name: 'role', label: 'ロール', type: 'select', required: true, options: roleOpts },
      { name: 'customerId', label: '顧客（顧客ロールのとき）', type: 'select', numeric: true, options: custOpts },
      { name: 'newPassword', label: '新しいパスワード（変更するときだけ）', type: 'password' },
      { name: 'canApproveDiscount', label: '値引きを承認できる', type: 'checkbox' },
      { name: 'isActive', label: '有効（外すとログインできなくなります）', type: 'checkbox' },
    ],
    create: (o) => api.post('/users', fixCustomer(o)),
    update: (u, o) => api.patch(`/users/${u.id}`, { ...fixCustomer(o), version: u.version }),
  });
});

// ================================================================ その他マスタ（タブ）
const SETTINGS_TABS = [
  ['product-types', '製品種別'], ['equipments', '設備'], ['carriers', '配送業者'], ['holidays', '休日'],
  ['checklist-items', '入稿チェック項目'], ['delivery-note-formats', '納品明細の書式'], ['accounts', '勘定科目'], ['company', '自社情報'],
];

const SETTINGS = {
  'product-types': {
    title: '製品種別',
    load: async () => (await api.get('/product-types')).items,
    cols: [
      { label: 'コード', get: (r) => r.code }, { label: '名称', get: (r) => r.name },
      { label: '並び順', cls: 'num', get: (r) => r.sortOrder }, { label: '状態', get: (r) => active(r.isActive) },
    ],
    fields: [
      { name: 'code', label: 'コード', required: true }, { name: 'name', label: '名称', required: true },
      { name: 'sortOrder', label: '並び順', type: 'number', required: true, default: 0 },
      { name: 'isActive', label: '使用中', type: 'checkbox', default: true },
    ],
    create: (o) => api.post('/product-types', o),
    update: (r, o) => api.patch(`/product-types/${r.id}`, o),
  },
  equipments: {
    title: '設備',
    load: async () => (await api.get('/equipments')).items,
    cols: [
      { label: 'コード', get: (r) => r.code }, { label: '名称', get: (r) => r.name },
      { label: '工程', get: (r) => PROCESS_TYPE[r.processType] ?? r.processType },
      { label: '重複予約可', get: (r) => yesNo(r.allowsOverlap) },
      { label: '並び順', cls: 'num', get: (r) => r.sortOrder }, { label: '状態', get: (r) => active(r.isActive) },
    ],
    fields: [
      { name: 'code', label: 'コード', required: true }, { name: 'name', label: '名称', required: true },
      { name: 'processType', label: '工程', type: 'select', required: true, options: pairs(PROCESS_TYPE) },
      { name: 'allowsOverlap', label: '同時に複数の予約を入れられる', type: 'checkbox' },
      { name: 'sortOrder', label: '並び順', type: 'number', required: true, default: 0 },
      { name: 'isActive', label: '使用中', type: 'checkbox', default: true },
    ],
    create: (o) => api.post('/equipments', o),
    update: (r, o) => api.patch(`/equipments/${r.id}`, o),
  },
  carriers: {
    title: '配送業者',
    load: () => api.get('/carriers', { includeInactive: 'true' }),
    cols: [
      { label: 'コード', get: (r) => r.code }, { label: '名称', get: (r) => r.name },
      { label: '追跡 URL', get: (r) => h`<span class="small">${r.trackingUrlTemplate}</span>` }, { label: '状態', get: (r) => active(r.isActive) },
    ],
    fields: [
      { name: 'code', label: 'コード', required: true }, { name: 'name', label: '名称', required: true },
      { name: 'trackingUrlTemplate', label: '追跡 URL のひな形', hint: '{trackingNo} が送り状番号に置き換わります' },
      { name: 'isActive', label: '使用中', type: 'checkbox', default: true },
    ],
    create: (o) => api.post('/carriers', o),
    update: (r, o) => api.patch(`/carriers/${r.id}`, o),
  },
  holidays: {
    title: '休日',
    note: '営業日の計算（納期・支払期日）で使います。',
    load: async () => (await api.get('/holidays')).items,
    cols: [{ label: '日付', get: (r) => date(r.date) }, { label: '名称', get: (r) => r.name }],
    fields: [
      { name: 'date', label: '日付', type: 'date', required: true },
      { name: 'name', label: '名称', required: true },
    ],
    create: (o) => api.post('/holidays', o),
    del: (r) => api.del(`/holidays/${r.id}`),
  },
  'checklist-items': {
    title: '入稿チェック項目',
    load: async () => (await api.get('/checklist-items')).items,
    cols: [
      { label: '項目名', get: (r) => r.name }, { label: '説明', get: (r) => r.description },
      { label: '並び順', cls: 'num', get: (r) => r.sortOrder }, { label: '状態', get: (r) => active(r.isActive) },
    ],
    fields: [
      { name: 'name', label: '項目名', required: true }, { name: 'description', label: '説明', type: 'textarea' },
      { name: 'sortOrder', label: '並び順', type: 'number', required: true, default: 0 },
      { name: 'isActive', label: '使用中', type: 'checkbox', default: true },
    ],
    create: (o) => api.post('/checklist-items', o),
    update: (r, o) => api.patch(`/checklist-items/${r.id}`, o),
  },
  'delivery-note-formats': {
    title: '納品明細の書式',
    note: 'テンプレートは backend/templates/delivery-notes にある xlsx のファイル名を指定します。セル位置・列の対応は JSON で入力します。',
    load: () => api.get('/delivery-note-formats'),
    cols: [
      { label: '名称', get: (r) => h`${r.name}${r.isDefault ? h` <span class="badge">既定</span>` : ''}` },
      { label: 'テンプレート', get: (r) => r.templateFileName },
      { label: '明細開始行', cls: 'num', get: (r) => r.detailStartRow },
      { label: 'ヘッダーのセル', get: (r) => h`<code class="small">${JSON.stringify(r.headerCells)}</code>` },
      { label: '明細の列', get: (r) => h`<code class="small">${JSON.stringify(r.columnMap)}</code>` },
    ],
    fields: [
      { name: 'name', label: '名称', required: true },
      { name: 'templateFileName', label: 'テンプレートのファイル名', default: 'standard.xlsx' },
      { name: 'headerCells', label: 'ヘッダーのセル（JSON）', type: 'json', required: true,
        default: '{"customerName":"B2","issuerName":"E2"}' },
      { name: 'detailStartRow', label: '明細開始行', type: 'number', required: true, default: 5 },
      { name: 'columnMap', label: '明細の列（JSON）', type: 'json', required: true,
        default: '{"orderNo":"A","productName":"B","spec":"C","orderedQuantity":"D","thisQuantity":"E","previousTotal":"F","remainingQuantity":"G","shipmentDate":"H","nextScheduledDate":"I","note":"J"}' },
      { name: 'isDefault', label: '既定の書式にする', type: 'checkbox' },
    ],
    editFields: [
      { name: 'name', label: '名称', required: true },
      { name: 'headerCells', label: 'ヘッダーのセル（JSON）', type: 'json', required: true },
      { name: 'detailStartRow', label: '明細開始行', type: 'number', required: true },
      { name: 'columnMap', label: '明細の列（JSON）', type: 'json', required: true },
      { name: 'isDefault', label: '既定の書式にする', type: 'checkbox' },
    ],
    create: (o) => api.post('/delivery-note-formats', o),
    update: (r, o) => api.patch(`/delivery-note-formats/${r.id}`, { ...o, version: r.version }),
  },
  accounts: {
    title: '勘定科目',
    note: 'システム科目はコード・区分・貸借・使用停止を変更できません。',
    load: async () => (await api.get('/accounts')).items,
    cols: [
      { label: 'コード', get: (r) => r.code }, { label: '科目名', get: (r) => r.name },
      { label: '区分', get: (r) => ACCOUNT_CATEGORY[r.category] ?? r.category },
      { label: '貸借', get: (r) => SIDE[r.normalSide] ?? r.normalSide },
      { label: '弥生の科目名', get: (r) => r.yayoiName },
      { label: 'システム', get: (r) => yesNo(r.isSystem) }, { label: '状態', get: (r) => active(r.isActive) },
    ],
    fields: [
      { name: 'code', label: '科目コード（4桁）', required: true, pattern: '\\d{4}' },
      { name: 'name', label: '科目名', required: true },
      { name: 'category', label: '区分', type: 'select', required: true, options: pairs(ACCOUNT_CATEGORY) },
      { name: 'normalSide', label: '貸借', type: 'select', required: true, options: pairs(SIDE) },
      { name: 'yayoiName', label: '弥生会計の科目名' },
      { name: 'isActive', label: '使用中', type: 'checkbox', default: true },
    ],
    create: (o) => api.post('/accounts', o),
    update: (r, o) => api.patch(`/accounts/${r.id}`, o),
  },
};

async function companyTab(box) {
  const c = await api.get('/company-settings').catch((e) => (e.status === 404 ? { version: 0 } : Promise.reject(e)));
  const fields = [
    { name: 'companyName', label: '会社名', required: true },
    { name: 'postalCode', label: '郵便番号' }, { name: 'address', label: '住所' },
    { name: 'phone', label: '電話' }, { name: 'email', label: 'メール', type: 'email' },
    { name: 'invoiceRegistrationNo', label: '適格請求書発行事業者の登録番号', required: true, pattern: 'T\\d{13}', hint: 'T＋13桁' },
    { name: 'bankAccountText', label: '振込先（請求書に印字）', type: 'textarea' },
    { name: 'defaultQuoteValidDays', label: '見積の有効日数', type: 'number', required: true, default: 30 },
    { name: 'defaultTaxRate', label: '標準税率（%）', type: 'number', required: true, default: 10 },
    { name: 'fiscalYearStartMonth', label: '期首月', type: 'number', required: true, default: 4 },
    { name: 'portalEnabled', label: '顧客向けページを使う', type: 'checkbox' },
  ];
  box.innerHTML = html`<form class="card" id="company"><h3 style="margin-top:0">自社情報</h3>${fieldsHtml(fields, c)}
    <div class="actions"><button class="btn primary">保存</button></div></form>`;
  const form = box.querySelector('#company');
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const o = readForm(form);
    for (const k of ['postalCode', 'address', 'phone', 'email', 'bankAccountText']) if (o[k] === undefined) o[k] = null;
    await run(() => api.put('/company-settings', { ...o, version: c.version }), '保存しました');
    reload();
  };
}

register('/settings', async ({ el, query }) => {
  const tab = query.get('tab') || SETTINGS_TABS[0][0];
  el.innerHTML = html`<h2>その他マスタ</h2>
    <div class="tabs">${SETTINGS_TABS.map(([k, l]) => h`<a href="#/settings?tab=${k}" class="${k === tab ? 'on' : ''}">${l}</a>`)}</div>
    <div id="tabbody"></div>`;
  const box = el.querySelector('#tabbody');
  if (tab === 'company') return companyTab(box);
  const cfg = SETTINGS[tab];
  if (!cfg) { box.innerHTML = html`<p class="empty">タブが見つかりません</p>`; return; }
  await crud(box, cfg);
});

// ================================================================ 既存 Excel 取込
function importResult(j) {
  return h`<div class="card"><h3 style="margin-top:0">結果：${IMPORT_TYPE[j.importType] ?? j.importType}（${j.fileName}）</h3>
    <p>${badge(j.status, IMPORT_STATUS)}　全 ${num(j.totalRows)} 行／成功 ${num(j.successRows)} 行／エラー ${num(j.errorRows)} 行</p>
    ${j.status === 'VALIDATED' ? h`<p class="notice">確認のみ（まだ取り込んでいません）。問題がなければ「確認のみ」を外して取り込んでください。</p>` : ''}
    ${table(j.errors, [
      { label: '行', cls: 'num', get: (e) => e.row },
      { label: '列', get: (e) => e.column },
      { label: '種別', get: (e) => (e.level === 'warning' ? '警告' : 'エラー') },
      { label: '内容', get: (e) => e.message },
    ], 'エラー・警告はありません')}</div>`;
}

register('/imports', async ({ el }) => {
  const list = await api.get('/imports');
  el.innerHTML = html`<h2>既存 Excel の取込</h2>
    <form class="card" id="imp"><div class="row">
      <label>取込の種類 *<select name="importType" required>${options(pairs(IMPORT_TYPE), 'ITEMS')}</select></label>
      <label>ファイル（xlsx） *<input type="file" name="file" accept=".xlsx" required></label></div>
      <label><input type="checkbox" name="dryRun" checked> 確認のみ（取り込まずに内容を検証する）</label>
      <div class="actions"><button class="btn primary">実行</button></div></form>
    <div id="result"></div>
    <h3>取込の履歴</h3>
    ${table(list.items, [
      { label: '日時', get: (j) => dateTime(j.createdAt) },
      { label: '種類', get: (j) => IMPORT_TYPE[j.importType] ?? j.importType },
      { label: 'ファイル', get: (j) => j.fileName },
      { label: '結果', get: (j) => badge(j.status, IMPORT_STATUS) },
      { label: '全行', cls: 'num', get: (j) => num(j.totalRows) },
      { label: '成功', cls: 'num', get: (j) => num(j.successRows) },
      { label: 'エラー', cls: 'num', get: (j) => num(j.errorRows) },
      { label: '実行者', get: (j) => j.importedByName },
      { label: '', get: (j) => h`<button class="btn small" data-job="${j.id}">詳細</button>` },
    ], '取込の履歴はありません')}`;
  const form = el.querySelector('#imp');
  const result = el.querySelector('#result');
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = ev.submitter; if (btn) btn.disabled = true;
    try {
      const fd = new FormData();
      fd.append('importType', form.importType.value);
      fd.append('dryRun', form.dryRun.checked ? 'true' : 'false');
      fd.append('file', form.file.files[0]);
      const j = await run(() => api.post('/imports', fd), form.dryRun.checked ? '検証しました' : '取込を実行しました');
      sessionStorage.setItem('pl-last-import', String(j.id));
      reload();
    } catch { /* toast 済み */ } finally { if (btn) btn.disabled = false; }
  };
  const showJob = async (id) => {
    try { result.innerHTML = html`${importResult(await api.get(`/imports/${id}`))}`; } catch (e) { toast(errorText(e), 'error'); }
  };
  el.querySelectorAll('[data-job]').forEach((b) => { b.onclick = () => showJob(b.dataset.job); });
  const last = sessionStorage.getItem('pl-last-import');
  if (last) { sessionStorage.removeItem('pl-last-import'); await showJob(last); }
});
