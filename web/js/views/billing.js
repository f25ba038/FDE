// 請求・入金：請求候補／請求書／入金・消込／売掛金／売上／原価／粗利（SCR-080〜085）
import { register, menu, go, reload } from '../app.js';
import { api } from '../api.js';
import {
  html, h, raw, table, modal, run, toast, formData, options, badge, yen, num, date, dateTime, today,
} from '../ui.js';

const AC = ['ACCOUNTING', 'ADMIN'];
const SA_AC = ['SALES', 'ACCOUNTING', 'ADMIN'];
const G = '請求・入金';

menu('請求候補', '/billing', { roles: AC, group: G, order: 300 });
menu('請求書', '/invoices', { roles: SA_AC, group: G, order: 310 });
menu('入金・消込', '/payments', { roles: AC, group: G, order: 320 });
menu('売掛金・期日超過', '/receivables', { roles: SA_AC, group: G, order: 330 });
menu('売上一覧', '/sales', { roles: SA_AC, group: G, order: 340 });
menu('原価記録', '/costs', { roles: ['SALES', 'PRODUCTION', 'ACCOUNTING', 'ADMIN'], group: G, order: 350 });
menu('粗利分析', '/profits', { roles: SA_AC, group: G, order: 360 });

const INV_STATUS = { DRAFT: '下書き', ISSUED: '発行済', PARTIALLY_PAID: '一部入金', PAID: '入金済', CANCELLED: '取消' };
const PAY_STATUS = { ACTIVE: '有効', CANCELLED: '取消' };
const SALE_STATUS = { ACTIVE: '有効', CANCELLED: '取消' };
const BILLING_MODE = { MONTHLY: '締め日まとめ', PER_SHIPMENT: '出荷ごと' };
const METHOD = { BANK_TRANSFER: '銀行振込', CASH: '現金', OTHER: 'その他' };
const COST_TYPE = { PAPER: '用紙', INK: 'インキ', OUTSOURCE: '外注', PLATE: '版', SHIPPING: '運送', OTHER: 'その他' };
const COST_KIND = { ESTIMATE: '見込み', ACTUAL: '実額' };
const COST_BASIS = { ACTUAL: '実額', ESTIMATE: '見込み', MIXED: '混在', NONE: '原価なし' };

const isAC = (me) => AC.includes(me.role);
const entries = (map) => Object.entries(map).map(([value, name]) => ({ id: value, name }));

/** 検索条件をハッシュのクエリにして再表示 */
function nav(base, obj) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null && v !== '' && v !== false) qs.append(k, v);
  const target = base + (qs.toString() ? '?' + qs : '');
  if (location.hash === '#' + target) reload(); else go(target);
}
const q = (query) => Object.fromEntries(query.entries());

/** ページ送り（{items,total,page,pageSize}） */
function pager(res, base, query) {
  const pages = Math.max(1, Math.ceil((res.total || 0) / (res.pageSize || 20)));
  const link = (p) => { const o = q(query); o.page = p; return '#' + base + '?' + new URLSearchParams(o); };
  return h`<div class="toolbar"><span class="muted">全 ${num(res.total)} 件（${res.page} / ${pages} ページ）</span>
    ${res.page > 1 ? h`<a class="btn small" href="${link(res.page - 1)}">前へ</a>` : ''}
    ${res.page < pages ? h`<a class="btn small" href="${link(res.page + 1)}">次へ</a>` : ''}</div>`;
}

let customerCache = null;
async function customers() {
  if (!customerCache) customerCache = (await api.get('/customers', { pageSize: 100 })).items;
  return customerCache;
}
const customerSelect = (list, value, name = 'customerId', blank = 'すべての顧客') =>
  h`<select name="${name}">${blank !== null ? h`<option value="">${blank}</option>` : ''}${options(list, value)}</select>`;

/** 理由入力のモーダル */
function reasonModal(title, onReason, label = '実行') {
  modal(title, html`<label>理由<textarea name="reason" required maxlength="500" rows="3"></textarea></label>`,
    async (f) => onReason(f.reason.value.trim()), label);
}

// ================================================================ 請求候補（SCR-080）
register('/billing', async ({ el, query }) => {
  const asOf = query.get('asOf') || today();
  const res = await api.get('/billing/candidates', { asOf });
  el.innerHTML = html`<h2>請求候補（出荷済み・未請求の売上）</h2>
    <form class="toolbar" id="f"><label>基準日 <input type="date" name="asOf" value="${asOf}"></label>
      <button class="btn">表示</button></form>
    ${res.items.length === 0 ? h`<p class="empty">未請求の売上はありません。</p>` : ''}
    ${res.items.map((c, i) => h`<form class="card" data-cand="${i}">
      <h3>${c.customerName} <span class="muted">（${BILLING_MODE[c.billingMode] ?? c.billingMode}）</span></h3>
      <p>${c.billingMode === 'MONTHLY'
        ? h`締め日 ${date(c.closingDate)}（期間 ${date(c.periodFrom)}〜${date(c.periodTo)}）${c.isClosingPassed ? h` <span class="badge st-ISSUED">締め日経過</span>` : h` <span class="muted">締め日前</span>`}`
        : ''} 未請求 ${c.uninvoicedSalesCount} 件・${yen(c.uninvoicedAmount)}（税抜）</p>
      ${table(c.sales, [
        { label: '', get: (s) => h`<input type="checkbox" name="sale" value="${s.id}" checked>` },
        { label: '売上日', get: (s) => date(s.salesDate) },
        { label: '出荷番号', get: (s) => s.shipmentNo },
        { label: '受注番号', get: (s) => s.orderNo },
        { label: '内容', get: (s) => h`<a href="#/cases/${s.caseId}">${s.description}</a>` },
        { label: '数量', get: (s) => num(s.quantity), cls: 'num' },
        { label: '金額（税抜）', get: (s) => yen(s.amount), cls: 'num' },
        { label: '税率', get: (s) => s.taxRate + '%', cls: 'num' },
      ])}
      <div class="actions">
        <label>発行日 <input type="date" name="issueDate" value="${today()}" required></label>
        <label>備考 <input name="note" maxlength="1000"></label>
        <button class="btn primary">選択した売上で請求書を作成</button>
      </div></form>`)}`;
  el.querySelector('#f').onsubmit = (ev) => { ev.preventDefault(); nav('/billing', formData(ev.target)); };
  el.querySelectorAll('[data-cand]').forEach((form) => {
    const c = res.items[Number(form.dataset.cand)];
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const saleIds = [...form.querySelectorAll('[name=sale]:checked')].map((x) => Number(x.value));
      if (saleIds.length === 0) { toast('売上を選んでください', 'error'); return; }
      const body = { billingType: c.billingMode, customerId: c.customerId, issueDate: form.issueDate.value, saleIds };
      if (c.billingMode === 'MONTHLY' && c.closingDate) body.closingDate = c.closingDate;
      if (form.note.value.trim()) body.note = form.note.value.trim();
      const btn = ev.submitter; if (btn) btn.disabled = true;
      try {
        const inv = await run(() => api.post('/invoices', body), '請求書（下書き）を作成しました');
        go(`/invoices/${inv.id}`);
      } catch { /* toast 済み */ } finally { if (btn) btn.disabled = false; }
    };
  });
});

// ================================================================ 請求書一覧（SCR-081）
register('/invoices', async ({ el, query, me }) => {
  const cs = await customers();
  const qq = q(query);
  const res = await api.get('/invoices', {
    status: qq.status, customerId: qq.customerId, overdue: qq.overdue, page: qq.page || 1, pageSize: 50,
  });
  el.innerHTML = html`<h2>請求書</h2>
    <form class="toolbar" id="f">
      <select name="status"><option value="">すべての状態</option>${options(entries(INV_STATUS), qq.status)}</select>
      ${customerSelect(cs, qq.customerId)}
      <label><input type="checkbox" name="overdue" value="true" ${qq.overdue ? raw('checked') : ''}> 期日超過のみ</label>
      <button class="btn">検索</button>
      ${isAC(me) ? h`<a class="btn primary" href="#/billing">請求候補から作成</a>` : ''}
    </form>
    ${table(res.items, [
      { label: '請求番号', get: (i) => h`<a href="#/invoices/${i.id}">${i.invoiceNo ?? '（下書き）'}</a>` },
      { label: '顧客', get: (i) => i.customerName },
      { label: '区分', get: (i) => BILLING_MODE[i.billingType] ?? i.billingType },
      { label: '発行日', get: (i) => date(i.issueDate) },
      { label: '支払期日', get: (i) => h`${date(i.dueDate)}${i.isOverdue ? h` <span class="badge st-overdue">超過</span>` : ''}` },
      { label: '状態', get: (i) => badge(i.status, INV_STATUS) },
      { label: '請求額', get: (i) => yen(i.totalAmount), cls: 'num' },
      { label: '入金済', get: (i) => yen(i.paidAmount), cls: 'num' },
      { label: '残額', get: (i) => yen(i.balance), cls: 'num' },
    ], '請求書がありません')}
    ${pager(res, '/invoices', query)}`;
  el.querySelector('#f').onsubmit = (ev) => {
    ev.preventDefault();
    const f = ev.target;
    nav('/invoices', { status: f.status.value, customerId: f.customerId.value, overdue: f.overdue.checked ? 'true' : '' });
  };
});

// ================================================================ 請求書詳細
register('/invoices/:id', async ({ el, params, me }) => {
  const inv = await api.get(`/invoices/${params.id}`);
  const ac = isAC(me);
  const draft = inv.status === 'DRAFT';
  const issued = ['ISSUED', 'PARTIALLY_PAID', 'PAID'].includes(inv.status);
  el.innerHTML = html`<p><a href="#/invoices">← 請求書一覧</a></p>
    <h2>請求書 ${inv.invoiceNo ?? '（下書き）'} ${badge(inv.status, INV_STATUS)}
      ${inv.isOverdue ? h`<span class="badge st-overdue">期日超過</span>` : ''}</h2>
    <div class="actions">
      <a class="btn" href="${api.fileUrl(`/invoices/${inv.id}/pdf`)}" target="_blank">${draft ? 'PDF プレビュー' : 'PDF'}</a>
      ${ac && draft ? h`<button class="btn" id="edit">発行日・備考を変更</button>
        <button class="btn primary" id="issue">発行する</button>
        <button class="btn danger" id="del">下書きを削除</button>` : ''}
      ${ac && issued ? h`<button class="btn primary" id="send">${inv.sentAt ? '再送付' : '顧客へ送付'}</button>` : ''}
      ${ac && inv.status === 'ISSUED' ? h`<button class="btn danger" id="cancel">取消</button>` : ''}
    </div>
    <div class="grid">
      <div class="card"><table class="props">
        <tr><th>顧客</th><td>${inv.customerName}</td></tr>
        <tr><th>請求区分</th><td>${BILLING_MODE[inv.billingType] ?? inv.billingType}</td></tr>
        <tr><th>対象期間</th><td>${date(inv.periodFrom)} 〜 ${date(inv.periodTo)}</td></tr>
        <tr><th>発行日</th><td>${date(inv.issueDate)}</td></tr>
        <tr><th>支払期日</th><td>${date(inv.dueDate)}</td></tr>
        <tr><th>登録番号</th><td>${inv.registrationNo || '—'}</td></tr>
        <tr><th>発行日時</th><td>${dateTime(inv.issuedAt)}</td></tr>
        <tr><th>送付日時</th><td>${dateTime(inv.sentAt)}</td></tr>
        ${inv.cancelledReason ? h`<tr><th>取消理由</th><td>${inv.cancelledReason}</td></tr>` : ''}
        <tr><th>備考</th><td>${inv.note || '—'}</td></tr>
      </table></div>
      <div class="card"><table class="props">
        <tr><th>小計（税抜）</th><td class="num">${yen(inv.subtotal)}</td></tr>
        <tr><th>消費税</th><td class="num">${yen(inv.taxAmount)}</td></tr>
        <tr><th>請求額（税込）</th><td class="num"><b>${yen(inv.totalAmount)}</b></td></tr>
        <tr><th>入金済</th><td class="num">${yen(inv.paidAmount)}</td></tr>
        <tr><th>残額</th><td class="num"><b>${yen(inv.balance)}</b></td></tr>
      </table>
      ${table(inv.taxSummaries, [
        { label: '税率', get: (s) => s.taxRate + '%', cls: 'num' },
        { label: '対象額', get: (s) => yen(s.taxableAmount), cls: 'num' },
        { label: '消費税', get: (s) => yen(s.taxAmount), cls: 'num' },
      ])}</div>
    </div>
    <h3>明細</h3>
    ${table(inv.lines, [
      { label: 'No', get: (l) => l.lineNo, cls: 'num' },
      { label: '取引日', get: (l) => date(l.transactionDate) },
      { label: '内容', get: (l) => l.description },
      { label: '数量', get: (l) => h`${num(l.quantity)} ${l.unit ?? ''}`, cls: 'num' },
      { label: '金額（税抜）', get: (l) => yen(l.amount), cls: 'num' },
      { label: '税率', get: (l) => l.taxRate + '%', cls: 'num' },
      ...(ac && draft && inv.lines.length > 1
        ? [{ label: '', get: (l) => h`<button class="btn small" data-exclude="${l.saleId}">除外</button>` }] : []),
    ])}`;

  const on = (sel, fn) => { const b = el.querySelector(sel); if (b) b.onclick = fn; };
  on('#issue', async () => {
    if (!confirm('請求書を発行します。発行後は明細を変更できません。よろしいですか？')) return;
    await run(() => api.post(`/invoices/${inv.id}/issue`, { version: inv.version }), '発行しました').then(reload, () => {});
  });
  on('#del', async () => {
    if (!confirm('この下書きを削除しますか？')) return;
    await run(() => api.del(`/invoices/${inv.id}`), '削除しました').then(() => go('/invoices'), () => {});
  });
  on('#edit', () => modal('発行日・備考の変更', html`
      <label>発行日<input type="date" name="issueDate" value="${inv.issueDate}" required></label>
      <label>備考<textarea name="note" maxlength="1000" rows="3">${inv.note ?? ''}</textarea></label>`,
    async (f) => {
      await run(() => api.patch(`/invoices/${inv.id}`, { version: inv.version, issueDate: f.issueDate.value, note: f.note.value || null }), '変更しました');
      reload();
    }));
  el.querySelectorAll('[data-exclude]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('この明細を請求書から外します（売上は未請求に戻ります）。')) return;
      await run(() => api.patch(`/invoices/${inv.id}`, { version: inv.version, excludeSaleIds: [Number(b.dataset.exclude)] }), '明細を除外しました')
        .then(reload, () => {});
    };
  });
  on('#send', async () => {
    if (!confirm('顧客へ請求書（PDF 添付）を送付します。よろしいですか？')) return;
    await run(() => api.post(`/invoices/${inv.id}/send`, { version: inv.version, sendEmail: true }), '送付しました').then(reload, () => {});
  });
  on('#cancel', () => reasonModal('請求書の取消', async (reason) => {
    await run(() => api.post(`/invoices/${inv.id}/cancel`, { version: inv.version, reason }), '取り消しました');
    reload();
  }, '取り消す'));
});

// ================================================================ 入金一覧・登録（SCR-082）
register('/payments', async ({ el, query }) => {
  const cs = await customers();
  const qq = q(query);
  const res = await api.get('/payments', {
    customerId: qq.customerId, unallocated: qq.unallocated, from: qq.from, to: qq.to, page: qq.page || 1, pageSize: 50,
  });
  el.innerHTML = html`<h2>入金・消込</h2>
    <form class="toolbar" id="f">
      ${customerSelect(cs, qq.customerId)}
      <label>入金日 <input type="date" name="from" value="${qq.from ?? ''}"> 〜 <input type="date" name="to" value="${qq.to ?? ''}"></label>
      <label><input type="checkbox" name="unallocated" ${qq.unallocated ? raw('checked') : ''}> 未消込ありのみ</label>
      <button class="btn">検索</button>
      <button type="button" class="btn primary" id="new">入金登録</button>
    </form>
    ${table(res.items, [
      { label: '入金番号', get: (p) => h`<a href="#/payments/${p.id}">${p.paymentNo}</a>` },
      { label: '入金日', get: (p) => date(p.receivedDate) },
      { label: '顧客', get: (p) => p.customerName },
      { label: '振込名義', get: (p) => p.payerName ?? '' },
      { label: '方法', get: (p) => METHOD[p.method] ?? p.method },
      { label: '入金額', get: (p) => yen(p.amount), cls: 'num' },
      { label: '手数料', get: (p) => yen(p.feeAmount), cls: 'num' },
      { label: '消込済', get: (p) => yen(p.allocatedAmount), cls: 'num' },
      { label: '未消込', get: (p) => (p.unallocatedAmount > 0 ? h`<b>${yen(p.unallocatedAmount)}</b>` : yen(0)), cls: 'num' },
      { label: '状態', get: (p) => badge(p.status, PAY_STATUS) },
    ], '入金がありません')}
    ${pager(res, '/payments', query)}`;
  el.querySelector('#f').onsubmit = (ev) => {
    ev.preventDefault();
    const f = ev.target;
    nav('/payments', { customerId: f.customerId.value, from: f.from.value, to: f.to.value, unallocated: f.unallocated.checked ? 'true' : '' });
  };
  el.querySelector('#new').onclick = () => modal('入金登録', html`
      <label>顧客${customerSelect(cs, qq.customerId, 'customerId', null)}</label>
      <label>入金日<input type="date" name="receivedDate" value="${today()}" required></label>
      <label>入金額（円）<input type="number" name="amount" min="1" step="1" required></label>
      <label>振込手数料（顧客負担分を当社が負担した額・円）<input type="number" name="feeAmount" min="0" step="1" value="0"></label>
      <label>方法<select name="method">${options(entries(METHOD), 'BANK_TRANSFER')}</select></label>
      <label>振込名義<input name="payerName" maxlength="100"></label>
      <label>備考<textarea name="note" maxlength="1000" rows="2"></textarea></label>`,
    async (f) => {
      const d = formData(f);
      d.customerId = Number(d.customerId);
      const p = await run(() => api.post('/payments', d), '入金を登録しました');
      go(`/payments/${p.id}`);
    }, '登録');
});

// ================================================================ 入金詳細・消込
register('/payments/:id', async ({ el, params }) => {
  const p = await api.get(`/payments/${params.id}`);
  const active = p.status === 'ACTIVE';
  const cands = active ? (await api.get(`/payments/${p.id}/allocation-candidates`)).items : [];
  // 未消込額を残額の小さい順ではなく候補の並び（一致するもの→期日順）で割り当てた初期値
  let rest = p.unallocatedAmount;
  const init = new Map(cands.map((c) => { const a = Math.max(0, Math.min(rest, c.balance)); rest -= a; return [c.id, a]; }));
  el.innerHTML = html`<p><a href="#/payments">← 入金一覧</a></p>
    <h2>入金 ${p.paymentNo} ${badge(p.status, PAY_STATUS)}</h2>
    <div class="actions">
      ${active && p.allocations.length === 0 ? h`<button class="btn danger" id="cancel">入金を取り消す</button>` : ''}
    </div>
    <div class="card"><table class="props">
      <tr><th>顧客</th><td>${p.customerName}</td></tr>
      <tr><th>入金日</th><td>${date(p.receivedDate)}</td></tr>
      <tr><th>方法</th><td>${METHOD[p.method] ?? p.method}</td></tr>
      <tr><th>振込名義</th><td>${p.payerName ?? '—'}</td></tr>
      <tr><th>入金額</th><td class="num">${yen(p.amount)}</td></tr>
      <tr><th>手数料</th><td class="num">${yen(p.feeAmount)}</td></tr>
      <tr><th>消込済</th><td class="num">${yen(p.allocatedAmount)}</td></tr>
      <tr><th>未消込</th><td class="num"><b>${yen(p.unallocatedAmount)}</b></td></tr>
      <tr><th>備考</th><td style="white-space:pre-wrap">${p.note || '—'}</td></tr>
    </table></div>
    <h3>消込済みの請求</h3>
    ${table(p.allocations, [
      { label: '請求番号', get: (a) => h`<a href="#/invoices/${a.invoiceId}">${a.invoiceNo}</a>` },
      { label: '消込額', get: (a) => yen(a.amount), cls: 'num' },
      { label: '消込日時', get: (a) => dateTime(a.allocatedAt) },
      { label: '', get: (a) => h`<button class="btn small danger" data-unalloc="${a.id}">消込を取り消す</button>` },
    ], '消込はまだありません')}
    ${active ? h`<h3>消込候補（同じ顧客の入金待ちの請求）</h3>
      ${p.unallocatedAmount <= 0 ? h`<p class="muted">未消込額がありません。</p>` : ''}
      <form id="alloc">${table(cands, [
        { label: '請求番号', get: (c) => h`<a href="#/invoices/${c.id}">${c.invoiceNo}</a>` },
        { label: '発行日', get: (c) => date(c.issueDate) },
        { label: '支払期日', get: (c) => h`${date(c.dueDate)}${c.isOverdue ? h` <span class="badge st-overdue">超過</span>` : ''}` },
        { label: '請求額', get: (c) => yen(c.totalAmount), cls: 'num' },
        { label: '残額', get: (c) => h`${yen(c.balance)}${c.balance === p.unallocatedAmount ? h` <span class="badge st-PAID">一致</span>` : ''}`, cls: 'num' },
        { label: '消込額', get: (c) => h`<input type="number" min="0" max="${c.balance}" step="1" data-inv="${c.id}" value="${init.get(c.id) || ''}" style="width:9em">`, cls: 'num' },
      ], '入金待ちの請求はありません')}
      ${cands.length ? h`<div class="actions"><span>合計 <b id="sum"></b> ／ 未消込 ${yen(p.unallocatedAmount)}</span>
        <button class="btn primary">消込する</button></div>` : ''}</form>` : ''}`;

  el.querySelector('#cancel')?.addEventListener('click', () => reasonModal('入金の取消', async (reason) => {
    await run(() => api.post(`/payments/${p.id}/cancel`, { version: p.version, reason }), '入金を取り消しました');
    reload();
  }, '取り消す'));
  el.querySelectorAll('[data-unalloc]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('この消込を取り消しますか？')) return;
      await run(() => api.del(`/payments/${p.id}/allocations/${b.dataset.unalloc}`), '消込を取り消しました').then(reload, () => {});
    };
  });
  const form = el.querySelector('#alloc');
  if (form && cands.length) {
    const inputs = [...form.querySelectorAll('[data-inv]')];
    const total = () => inputs.reduce((s, i) => s + (Number(i.value) || 0), 0);
    const show = () => {
      const s = total();
      const sum = form.querySelector('#sum');
      sum.textContent = yen(s);
      sum.style.color = s > p.unallocatedAmount ? 'crimson' : '';
    };
    inputs.forEach((i) => { i.oninput = show; });
    show();
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const allocations = inputs.map((i) => ({ invoiceId: Number(i.dataset.inv), amount: Number(i.value) || 0 })).filter((a) => a.amount > 0);
      if (allocations.length === 0) { toast('消込額を入力してください', 'error'); return; }
      if (total() > p.unallocatedAmount) { toast('消込額の合計が未消込額を超えています', 'error'); return; }
      await run(() => api.post(`/payments/${p.id}/allocations`, { allocations }), '消込しました').then(reload, () => {});
    };
  }
});

// ================================================================ 売掛金・期日超過（SCR-083）
register('/receivables', async ({ el, query }) => {
  const asOf = query.get('asOf') || today();
  const [rec, over] = await Promise.all([api.get('/receivables', { asOf }), api.get('/receivables/overdue')]);
  const sum = (k) => rec.items.reduce((s, x) => s + (x[k] || 0), 0);
  el.innerHTML = html`<h2>売掛金残高</h2>
    <form class="toolbar" id="f"><label>基準日 <input type="date" name="asOf" value="${asOf}"></label><button class="btn">表示</button></form>
    <div class="grid">
      <div class="card kpi"><span class="muted">売掛金残高</span><b>${yen(sum('balance'))}</b></div>
      <div class="card kpi"><span class="muted">期日超過（請求残）</span><b>${yen(sum('overdue1to30') + sum('overdue31to60') + sum('overdueOver60'))}</b></div>
      <div class="card kpi"><span class="muted">未請求売上（税込）</span><b>${yen(sum('uninvoicedAmount'))}</b></div>
    </div>
    ${table(rec.items, [
      { label: '顧客コード', get: (r) => r.customerCode },
      { label: '顧客', get: (r) => h`<a href="#/invoices?customerId=${r.customerId}">${r.customerName}</a>` },
      { label: '担当営業', get: (r) => r.salesUserName ?? '' },
      { label: '期日前', get: (r) => yen(r.notDue), cls: 'num' },
      { label: '超過 1〜30日', get: (r) => yen(r.overdue1to30), cls: 'num' },
      { label: '超過 31〜60日', get: (r) => yen(r.overdue31to60), cls: 'num' },
      { label: '超過 61日〜', get: (r) => yen(r.overdueOver60), cls: 'num' },
      { label: '未請求（税込）', get: (r) => yen(r.uninvoicedAmount), cls: 'num' },
      { label: '残高', get: (r) => h`<b>${yen(r.balance)}</b>`, cls: 'num' },
    ], '売掛金はありません')}
    <p class="muted">残高＝入金待ちの請求残＋未請求の売上（税込）− 未消込の入金。</p>
    <h2>支払期日を過ぎた請求</h2>
    ${table(over.items, [
      { label: '請求番号', get: (i) => h`<a href="#/invoices/${i.id}">${i.invoiceNo}</a>` },
      { label: '顧客', get: (i) => i.customerName },
      { label: '発行日', get: (i) => date(i.issueDate) },
      { label: '支払期日', get: (i) => date(i.dueDate) },
      { label: '状態', get: (i) => badge(i.status, INV_STATUS) },
      { label: '請求額', get: (i) => yen(i.totalAmount), cls: 'num' },
      { label: '残額', get: (i) => h`<b>${yen(i.balance)}</b>`, cls: 'num' },
    ], '期日超過の請求はありません')}`;
  el.querySelector('#f').onsubmit = (ev) => { ev.preventDefault(); nav('/receivables', formData(ev.target)); };
});

// ================================================================ 売上一覧
register('/sales', async ({ el, query }) => {
  const cs = await customers();
  const qq = q(query);
  const res = await api.get('/sales', {
    customerId: qq.customerId, invoiced: qq.invoiced, from: qq.from, to: qq.to, page: qq.page || 1, pageSize: 50,
  });
  const total = res.items.reduce((s, x) => s + (x.status === 'ACTIVE' ? x.amount : 0), 0);
  el.innerHTML = html`<h2>売上一覧</h2>
    <form class="toolbar" id="f">
      ${customerSelect(cs, qq.customerId)}
      <select name="invoiced">${options([{ id: '', name: 'すべて' }, { id: 'false', name: '未請求' }, { id: 'true', name: '請求済み' }], qq.invoiced ?? '')}</select>
      <label>売上日 <input type="date" name="from" value="${qq.from ?? ''}"> 〜 <input type="date" name="to" value="${qq.to ?? ''}"></label>
      <button class="btn">検索</button>
    </form>
    ${table(res.items, [
      { label: '売上日', get: (s) => date(s.salesDate) },
      { label: '顧客', get: (s) => s.customerName },
      { label: '出荷番号', get: (s) => s.shipmentNo },
      { label: '受注番号', get: (s) => s.orderNo },
      { label: '内容', get: (s) => h`<a href="#/cases/${s.caseId}">${s.description}</a>` },
      { label: '数量', get: (s) => num(s.quantity), cls: 'num' },
      { label: '金額（税抜）', get: (s) => yen(s.amount), cls: 'num' },
      { label: '消費税', get: (s) => yen(s.taxAmount), cls: 'num' },
      { label: '状態', get: (s) => badge(s.status, SALE_STATUS) },
      { label: '請求書', get: (s) => (s.invoiceId ? h`<a href="#/invoices/${s.invoiceId}">${s.invoiceNo ?? '下書き'}</a>` : h`<span class="muted">未請求</span>`) },
    ], '売上がありません')}
    <p>このページの売上合計（税抜・有効分）：<b>${yen(total)}</b></p>
    ${pager(res, '/sales', query)}`;
  el.querySelector('#f').onsubmit = (ev) => { ev.preventDefault(); nav('/sales', formData(ev.target)); };
});

// ================================================================ 原価記録（SCR-084）
let caseCache = null;
async function caseList() {
  if (!caseCache) caseCache = (await api.get('/cases', { pageSize: 100, sort: '-caseNo' })).items;
  return caseCache;
}

function costForm(c, cases) {
  const isNew = !c.id;
  return html`
    ${isNew ? h`<label>案件<select name="caseId" required><option value="">選択してください</option>
      ${options(cases, c.caseId, (x) => x.id, (x) => `${x.caseNo} ${x.title}`)}</select></label>
      <label>区分<select name="kind">${options(entries(COST_KIND), c.kind || 'ACTUAL')}</select></label>` : ''}
    <label>原価日<input type="date" name="costDate" value="${c.costDate || today()}" required></label>
    <label>費目<select name="costType">${options(entries(COST_TYPE), c.costType || 'PAPER')}</select></label>
    <label>内容<input name="description" maxlength="200" required value="${c.description ?? ''}"></label>
    <div class="row">
      <label>数量<input type="number" name="quantity" step="1" value="${c.quantity ?? ''}"></label>
      <label>単価（円）<input type="number" name="unitCost" step="1" value="${c.unitCost ?? ''}"></label>
    </div>
    <div class="row">
      <label>金額（税抜・円）<input type="number" name="amount" min="0" step="1" required value="${c.amount ?? ''}"></label>
      <label>税率（%）<select name="taxRate">${options([{ id: 10, name: '10%' }, { id: 8, name: '8%' }, { id: 0, name: '0%（対象外）' }], c.taxRate ?? 10)}</select></label>
    </div>
    <label>備考<textarea name="note" maxlength="1000" rows="2">${c.note ?? ''}</textarea></label>`;
}
function costAutoAmount(wrap) {
  const f = wrap.querySelector('form');
  const calc = () => { if (f.quantity.value && f.unitCost.value) f.amount.value = Number(f.quantity.value) * Number(f.unitCost.value); };
  f.quantity.addEventListener('input', calc);
  f.unitCost.addEventListener('input', calc);
}

register('/costs', async ({ el, query, me }) => {
  const canEdit = ['PRODUCTION', 'ACCOUNTING', 'ADMIN'].includes(me.role);
  const canDelete = isAC(me);
  const cases = await caseList();
  const qq = q(query);
  const res = await api.get('/cost-entries', { caseId: qq.caseId, from: qq.from, to: qq.to, page: qq.page || 1, pageSize: 50 });
  el.innerHTML = html`<h2>原価記録</h2>
    <form class="toolbar" id="f">
      <select name="caseId"><option value="">すべての案件</option>${options(cases, qq.caseId, (x) => x.id, (x) => `${x.caseNo} ${x.title}`)}</select>
      <label>原価日 <input type="date" name="from" value="${qq.from ?? ''}"> 〜 <input type="date" name="to" value="${qq.to ?? ''}"></label>
      <button class="btn">検索</button>
      ${canEdit ? h`<button type="button" class="btn primary" id="new">原価を登録</button>` : ''}
    </form>
    ${table(res.items, [
      { label: '原価日', get: (c) => date(c.costDate) },
      { label: '案件', get: (c) => h`<a href="#/cases/${c.caseId}">${c.caseNo}</a> ${c.caseTitle}` },
      { label: '費目', get: (c) => COST_TYPE[c.costType] ?? c.costType },
      { label: '区分', get: (c) => COST_KIND[c.kind] ?? c.kind },
      { label: '内容', get: (c) => c.description },
      { label: '数量', get: (c) => num(c.quantity), cls: 'num' },
      { label: '単価', get: (c) => yen(c.unitCost), cls: 'num' },
      { label: '金額（税抜）', get: (c) => yen(c.amount), cls: 'num' },
      { label: '税率', get: (c) => c.taxRate + '%', cls: 'num' },
      { label: '仕訳', get: (c) => (c.journalEntryId ? '計上済' : '') },
      { label: '', get: (c) => h`${canEdit ? h`<button class="btn small" data-edit="${c.id}">編集</button>` : ''}
        ${canDelete && c.kind === 'ESTIMATE' ? h`<button class="btn small danger" data-del="${c.id}">削除</button>` : ''}` },
    ], '原価の記録がありません')}
    ${pager(res, '/costs', query)}`;
  el.querySelector('#f').onsubmit = (ev) => { ev.preventDefault(); nav('/costs', formData(ev.target)); };
  el.querySelector('#new')?.addEventListener('click', () => {
    const w = modal('原価の登録', costForm({ caseId: qq.caseId }, cases), async (f) => {
      const d = formData(f);
      d.caseId = Number(d.caseId);
      d.taxRate = Number(d.taxRate);
      await run(() => api.post('/cost-entries', d), '原価を登録しました');
      reload();
    }, '登録');
    costAutoAmount(w);
  });
  el.querySelectorAll('[data-edit]').forEach((b) => {
    b.onclick = () => {
      const c = res.items.find((x) => x.id === Number(b.dataset.edit));
      const w = modal(`原価の編集（${c.caseNo}・${COST_KIND[c.kind]}）`, costForm(c, cases), async (f) => {
        const body = {
          version: c.version,
          costDate: f.costDate.value,
          costType: f.costType.value,
          description: f.description.value,
          quantity: f.quantity.value === '' ? null : Number(f.quantity.value),
          unitCost: f.unitCost.value === '' ? null : Number(f.unitCost.value),
          amount: Number(f.amount.value),
          taxRate: Number(f.taxRate.value),
          note: f.note.value || null,
        };
        await run(() => api.patch(`/cost-entries/${c.id}`, body), '原価を更新しました');
        reload();
      });
      costAutoAmount(w);
    };
  });
  el.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('この見込み原価を削除しますか？')) return;
      await run(() => api.del(`/cost-entries/${b.dataset.del}`), '削除しました').then(reload, () => {});
    };
  });
});

// ================================================================ 粗利分析（SCR-085）
register('/profits', async ({ el, query }) => {
  const qq = q(query);
  const tab = qq.tab === 'customers' ? 'customers' : 'cases';
  const cs = await customers();
  const res = tab === 'cases'
    ? await api.get('/profits/cases', { from: qq.from, to: qq.to, customerId: qq.customerId, page: qq.page || 1, pageSize: 100 })
    : await api.get('/profits/customers', { from: qq.from, to: qq.to });
  const tot = res.items.reduce((s, x) => ({ sales: s.sales + x.salesAmount, cost: s.cost + x.costAmount }), { sales: 0, cost: 0 });
  const link = (t) => '#/profits?' + new URLSearchParams({ ...qq, tab: t, page: 1 });
  const rate = (r) => h`<span style="${r < 0 ? 'color:crimson' : ''}">${r.toFixed(1)}%</span>`;
  el.innerHTML = html`<h2>粗利分析</h2>
    <div class="tabs"><a href="${link('cases')}" class="${tab === 'cases' ? 'on' : ''}">案件別</a>
      <a href="${link('customers')}" class="${tab === 'customers' ? 'on' : ''}">顧客別</a></div>
    <form class="toolbar" id="f">
      <label>期間 <input type="date" name="from" value="${qq.from ?? ''}"> 〜 <input type="date" name="to" value="${qq.to ?? ''}"></label>
      ${tab === 'cases' ? customerSelect(cs, qq.customerId) : ''}
      <button class="btn">表示</button>
    </form>
    <div class="grid">
      <div class="card kpi"><span class="muted">売上（税抜）</span><b>${yen(tot.sales)}</b></div>
      <div class="card kpi"><span class="muted">原価</span><b>${yen(tot.cost)}</b></div>
      <div class="card kpi"><span class="muted">粗利</span><b>${yen(tot.sales - tot.cost)}</b></div>
      <div class="card kpi"><span class="muted">粗利率</span><b>${tot.sales ? (Math.round(((tot.sales - tot.cost) * 1000) / tot.sales) / 10).toFixed(1) + '%' : '—'}</b></div>
    </div>
    ${table(res.items, [
      ...(tab === 'cases' ? [
        { label: '案件番号', get: (r) => h`<a href="#/cases/${r.caseId}">${r.caseNo}</a>` },
        { label: '件名', get: (r) => r.caseTitle },
      ] : []),
      { label: '顧客', get: (r) => r.customerName },
      { label: '売上（税抜）', get: (r) => yen(r.salesAmount), cls: 'num' },
      { label: '原価', get: (r) => yen(r.costAmount), cls: 'num' },
      { label: '粗利', get: (r) => yen(r.grossProfit), cls: 'num' },
      { label: '粗利率', get: (r) => rate(r.grossProfitRate), cls: 'num' },
      { label: '原価の基準', get: (r) => COST_BASIS[r.costBasis] ?? r.costBasis },
    ], 'データがありません')}
    ${tab === 'cases' ? pager(res, '/profits', query) : ''}
    <p class="muted">原価は実額があれば実額、なければ見込みで計算しています。</p>`;
  el.querySelector('#f').onsubmit = (ev) => { ev.preventDefault(); nav('/profits', { ...formData(ev.target), tab }); };
});
