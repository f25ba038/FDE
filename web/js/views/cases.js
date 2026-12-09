// PrintLink — SCR-020 案件一覧 / SCR-022 受付登録（新規）
// 案件詳細 '/cases/:id' は caseDetail.js の担当。
import { register, menu, go } from '../app.js';
import { api } from '../api.js';
import { html, h, raw, table, run, badge, num, yen, date, today, options, formData, CASE_STATUS } from '../ui.js';

menu('案件一覧', '/cases', { group: '業務', order: 10 });
menu('新規受付', '/cases/new', { roles: ['SALES'], group: '業務', order: 11 });

const PAGE_SIZE = 20;
const SORTS = [
  ['-receivedDate', '受付日（新しい順）'], ['receivedDate', '受付日（古い順）'],
  ['dueDate', '希望納期（近い順）'], ['-dueDate', '希望納期（遠い順）'],
  ['-caseNo', '案件番号（降順）'], ['caseNo', '案件番号（昇順）'],
];
const SOURCES = [['PHONE', '電話'], ['EMAIL', 'メール'], ['FAX', 'FAX'], ['PORTAL', '顧客ポータル'], ['OTHER', 'その他']];

/** 顧客の選択肢（有効な顧客を最大 500 件） */
async function loadCustomers() {
  const all = [];
  for (let page = 1; page <= 5; page++) {
    const r = await api.get('/customers', { page, pageSize: 100 });
    all.push(...r.items);
    if (all.length >= r.total || r.items.length === 0) break;
  }
  return all;
}

const dueOf = (c) => c.confirmedDueDate ?? c.answeredDueDate ?? c.requestedDueDate;
const dueKind = (c) => (c.confirmedDueDate ? '確定' : c.answeredDueDate ? '回答' : '希望');

// ---------------- 案件一覧 ----------------
register('/cases', async ({ el, query }) => {
  const f = {
    status: query.get('status') || '',
    customerId: query.get('customerId') || '',
    q: query.get('q') || '',
    dueFrom: query.get('dueFrom') || '',
    dueTo: query.get('dueTo') || '',
    sort: query.get('sort') || '-receivedDate',
    page: Math.max(1, Number(query.get('page')) || 1),
  };
  const [list, customers] = await Promise.all([
    api.get('/cases', { ...f, pageSize: PAGE_SIZE }),
    loadCustomers(),
  ]);
  const pages = Math.max(1, Math.ceil(list.total / PAGE_SIZE));
  const statusList = Object.entries(CASE_STATUS).map(([id, name]) => ({ id, name }));
  const sortList = SORTS.map(([id, name]) => ({ id, name }));

  el.innerHTML = html`<div class="toolbar"><h2>案件一覧</h2><span class="spacer"></span>
    <a class="btn primary" href="#/cases/new">新規受付</a></div>
  <form class="card" id="filter">
    <div class="row">
      <label>状態<select name="status"><option value="">（すべて）</option>${options(statusList, f.status)}</select></label>
      <label>顧客<select name="customerId"><option value="">（すべて）</option>${options(customers, f.customerId, (c) => c.id, (c) => `${c.customerCode} ${c.name}`)}</select></label>
      <label>キーワード<input name="q" value="${f.q}" placeholder="件名・案件番号・顧客名・見積番号・受注番号"></label>
    </div>
    <div class="row">
      <label>納期（から）<input type="date" name="dueFrom" value="${f.dueFrom}"></label>
      <label>納期（まで）<input type="date" name="dueTo" value="${f.dueTo}"></label>
      <label>並び順<select name="sort">${options(sortList, f.sort)}</select></label>
      <div class="actions"><button class="btn primary">検索</button><button type="button" class="btn" id="clear">条件をクリア</button></div>
    </div>
  </form>
  <p class="muted">${num(list.total)} 件中 ${list.total ? (f.page - 1) * PAGE_SIZE + 1 : 0}〜${Math.min(f.page * PAGE_SIZE, list.total)} 件目</p>
  ${table(list.items, [
    { label: '案件番号', get: (c) => h`<a href="#/cases/${c.id}">${c.caseNo}</a>` },
    { label: '件名', get: (c) => c.title },
    { label: '顧客', get: (c) => c.customerName },
    { label: '状態', get: (c) => badge(c.status) },
    { label: '部数', get: (c) => num(c.quantity), cls: 'num' },
    { label: '受付日', get: (c) => date(c.receivedDate) },
    { label: '納期', get: (c) => h`${date(dueOf(c))} <span class="muted">${dueKind(c)}</span>` },
    { label: '担当営業', get: (c) => c.salesUserName ?? '—' },
    { label: '最新見積', get: (c) => (c.latestQuoteNo ? h`${c.latestQuoteNo}<br><span class="muted">${yen(c.latestQuoteTotal)}</span>` : '—') },
    { label: '受注番号', get: (c) => c.orderNo ?? '—' },
  ], '条件に合う案件はありません')}
  <div class="toolbar" style="margin-top:12px">
    <button class="btn small" id="prev" ${f.page <= 1 ? raw('disabled') : ''}>前へ</button>
    <span>${f.page} / ${pages} ページ</span>
    <button class="btn small" id="next" ${f.page >= pages ? raw('disabled') : ''}>次へ</button>
  </div>`;

  const toUrl = (o) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(o)) if (v !== '' && v !== undefined && !(k === 'page' && v === 1) && !(k === 'sort' && v === '-receivedDate')) qs.set(k, v);
    const s = qs.toString();
    return '/cases' + (s ? '?' + s : '');
  };
  const form = el.querySelector('#filter');
  form.onsubmit = (ev) => {
    ev.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    go(toUrl({ ...d, q: String(d.q || '').trim(), page: 1 }));
  };
  el.querySelector('#clear').onclick = () => go('/cases');
  el.querySelector('#prev').onclick = () => go(toUrl({ ...f, page: f.page - 1 }));
  el.querySelector('#next').onclick = () => go(toUrl({ ...f, page: f.page + 1 }));

  // 行クリックで案件詳細へ（リンク自体のクリックはそのまま）
  const rows = el.querySelectorAll('table.tbl tbody tr');
  rows.forEach((tr, i) => {
    tr.style.cursor = 'pointer';
    tr.onclick = (ev) => { if (!ev.target.closest('a')) go(`/cases/${list.items[i].id}`); };
  });
});

// ---------------- 新規受付 ----------------
register('/cases/new', async ({ el, query, me }) => {
  const [customers, productTypes, papers, processings, salesUsers] = await Promise.all([
    loadCustomers(),
    api.get('/product-types'),
    api.get('/items', { category: 'PAPER' }),
    api.get('/items', { category: 'PROCESSING' }),
    api.get('/users', { role: 'SALES' }).catch(() => ({ items: [] })),
  ]);
  const types = productTypes.items.filter((p) => p.isActive !== false);
  const presetCustomer = query.get('customerId') || '';
  const defaultSales = me.role === 'SALES' ? me.id : '';

  el.innerHTML = html`<h2>新規受付</h2>
  <form class="card" id="caseForm">
    <h3>受付</h3>
    <div class="row">
      <label>顧客（必須）<select name="customerId" data-type="number" required>
        <option value="">選択してください</option>${options(customers, presetCustomer, (c) => c.id, (c) => `${c.customerCode} ${c.name}`)}</select></label>
      <label>受付日（必須）<input type="date" name="receivedDate" required value="${today()}"></label>
      <label>受付方法（必須）<select name="source" required>${SOURCES.map(([v, l]) => h`<option value="${v}">${l}</option>`)}</select></label>
      <label>担当営業<select name="salesUserId" data-type="number"><option value="">（未設定）</option>${options(salesUsers.items, defaultSales)}</select></label>
    </div>
    <h3>内容</h3>
    <div class="row">
      <label style="flex-basis:320px">件名（必須・100文字まで）<input name="title" required maxlength="100"></label>
      <label>商品種別（必須）<select name="productTypeId" data-type="number" required>
        <option value="">選択してください</option>${options(types, '')}</select></label>
      <label>部数（必須）<input type="number" name="quantity" required min="1" max="9999999" step="1" inputmode="numeric"></label>
      <label>希望納期（必須）<input type="date" name="requestedDueDate" required></label>
    </div>
    <h3>仕様</h3>
    <div class="row">
      <label>用紙<select name="paperItemId" data-type="number"><option value="">（未定）</option>${options(papers.items, '', (x) => x.id, (x) => `${x.itemCode} ${x.name}`)}</select></label>
      <label>仕上がりサイズ<input name="finishedSize" maxlength="30" placeholder="A4 など"></label>
      <label>印刷仕様<input name="printSpec" maxlength="100" placeholder="両面4色 など"></label>
      <label>ページ数<input type="number" name="pageCount" min="1" step="1" inputmode="numeric"></label>
    </div>
    <fieldset><legend>加工</legend>
      ${processings.items.length
        ? processings.items.map((p) => h`<label style="display:inline-block;margin-right:12px"><input type="checkbox" data-processing="${p.id}"> ${p.name}</label>`)
        : h`<span class="muted">加工の品目が登録されていません</span>`}
    </fieldset>
    <label>仕様メモ（1000文字まで）<textarea name="specNote" maxlength="1000" rows="3"></textarea></label>
    <h3>納品・その他</h3>
    <div class="row">
      <label>納品先<select name="deliveryAddressId" data-type="number" id="delivery"><option value="">（顧客を選ぶと表示）</option></select></label>
      <label>顧客側の発注番号など<input name="customerReference"></label>
    </div>
    <label>社内メモ（2000文字まで）<textarea name="note" maxlength="2000" rows="3"></textarea></label>
    <div class="actions"><a class="btn" href="#/cases">キャンセル</a><button class="btn primary">受付を登録</button></div>
  </form>`;

  const form = el.querySelector('#caseForm');
  const delivery = el.querySelector('#delivery');
  const loadDelivery = async () => {
    const id = form.customerId.value;
    if (!id) { delivery.innerHTML = html`<option value="">（顧客を選ぶと表示）</option>`; return; }
    const r = await api.get(`/customers/${id}/delivery-addresses`).catch(() => ({ items: [] }));
    const list = r.items.filter((d) => d.isActive !== false);
    const def = list.find((d) => d.isDefault)?.id ?? '';
    delivery.innerHTML = html`<option value="">（指定なし）</option>${options(list, def, (d) => d.id, (d) => `${d.name}${d.address ? '（' + d.address + '）' : ''}`)}`;
  };
  form.customerId.onchange = loadDelivery;
  if (presetCustomer) loadDelivery();

  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = ev.submitter; if (btn) btn.disabled = true;
    const body = formData(form);
    const ids = [...form.querySelectorAll('[data-processing]')].filter((c) => c.checked).map((c) => Number(c.dataset.processing));
    if (ids.length) body.processingItemIds = ids;
    try {
      const c = await run(() => api.post('/cases', body), `案件を登録しました`);
      go(`/cases/${c.id}`);
    } catch { /* toast 済み */ } finally { if (btn) btn.disabled = false; }
  };
});
