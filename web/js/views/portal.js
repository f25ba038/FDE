// 顧客向けページ（マイページ）：自社の案件・見積依頼・見積の承諾・再注文・請求書
import { register, menu, reload, go } from '../app.js';
import { api } from '../api.js';
import { html, h, raw, table, modal, run, formData, options, yen, num, date, today, addDays } from '../ui.js';

const G = 'マイページ';
const CUST = ['CUSTOMER'];
menu('ご依頼一覧', '/portal', { roles: CUST, group: G, order: 10 });
menu('見積を依頼する', '/portal/new', { roles: CUST, group: G, order: 20 });
menu('請求書', '/portal/invoices', { roles: CUST, group: G, order: 30 });

/** 顧客向けの見積の状態 */
const QUOTE_STATUS = { SENT: 'ご回答済み（ご承諾待ち）', ACCEPTED: 'ご承諾済み', ORDERED: 'ご発注確定', EXPIRED: '有効期限切れ', LOST: '見送り' };
const PAID_STATUS = { UNPAID: '未入金', PARTIALLY_PAID: '一部入金', PAID: '入金済み' };

const statusBadge = (c) => h`<span class="badge st-${c.status}">${c.statusLabel}</span>`;

function pager(res) {
  const pages = Math.max(1, Math.ceil(res.total / res.pageSize));
  if (pages <= 1) return '';
  return h`<div class="toolbar"><span class="muted">${res.total} 件（${res.page} / ${pages} ページ）</span><span class="spacer"></span>
    <button class="btn small" data-page="${res.page - 1}" ${res.page <= 1 ? raw('disabled') : ''}>前へ</button>
    <button class="btn small" data-page="${res.page + 1}" ${res.page >= pages ? raw('disabled') : ''}>次へ</button></div>`;
}

// ---------------------------------------------------------------- 案件一覧
register('/portal', async ({ el, query, me }) => {
  const q = query.get('q') || '';
  const page = Number(query.get('page') || 1);
  const res = await api.get('/portal/cases', { q, page, pageSize: 20 });
  const waiting = res.items.filter((c) => c.quotes.some((x) => x.canAccept));
  el.innerHTML = html`<h2>ご依頼一覧</h2>
    <p class="muted">${me.customerName ?? ''} 様のご依頼の状況です。</p>
    ${waiting.length ? h`<div class="notice">ご承諾をお待ちしている見積が ${waiting.length} 件あります：
      ${waiting.map((c) => h`<a href="#/portal/cases/${c.id}">${c.caseNo} ${c.title}</a> `)}</div>` : ''}
    <form class="toolbar" id="search"><input name="q" value="${q}" placeholder="件名・受付番号" style="max-width:260px">
      <button class="btn">検索</button><span class="spacer"></span>
      <a class="btn primary" href="#/portal/new">＋ 見積を依頼する</a></form>
    ${table(res.items, [
      { label: '受付番号', get: (c) => h`<a href="#/portal/cases/${c.id}">${c.caseNo}</a>` },
      { label: '受付日', get: (c) => date(c.receivedDate) },
      { label: '件名', get: (c) => h`<a href="#/portal/cases/${c.id}">${c.title}</a>` },
      { label: '商品', get: (c) => c.productTypeName },
      { label: '数量', cls: 'num', get: (c) => num(c.quantity) },
      { label: 'ご希望納期', get: (c) => date(c.requestedDueDate) },
      { label: '納期', get: (c) => date(c.dueDate) },
      { label: '状況', get: (c) => statusBadge(c) },
    ], 'ご依頼はまだありません。「見積を依頼する」からご依頼ください。')}
    ${pager(res)}`;
  const form = el.querySelector('#search');
  form.onsubmit = (ev) => { ev.preventDefault(); go('/portal' + (form.q.value ? '?q=' + encodeURIComponent(form.q.value) : '')); };
  el.querySelectorAll('[data-page]').forEach((b) => {
    b.onclick = () => go(`/portal?${new URLSearchParams({ q, page: b.dataset.page })}`);
  });
});

// ---------------------------------------------------------------- 案件詳細
register('/portal/cases/:id', async ({ el, params }) => {
  const c = await api.get(`/portal/cases/${params.id}`);
  el.innerHTML = html`<p><a href="#/portal">← ご依頼一覧</a></p>
    <div class="toolbar"><h2 style="margin:0">${c.title}</h2>${statusBadge(c)}<span class="spacer"></span>
      <button class="btn" id="reorder">同じ内容で再注文</button></div>
    <div class="card"><dl class="props">
      <dt>受付番号</dt><dd>${c.caseNo}</dd>
      <dt>受付日</dt><dd>${date(c.receivedDate)}</dd>
      <dt>商品</dt><dd>${c.productTypeName}</dd>
      <dt>数量</dt><dd>${num(c.quantity)}</dd>
      <dt>用紙</dt><dd>${c.paperName || '—'}</dd>
      <dt>仕上がりサイズ</dt><dd>${c.finishedSize || '—'}</dd>
      <dt>印刷仕様</dt><dd>${c.printSpec || '—'}</dd>
      <dt>ご希望納期</dt><dd>${date(c.requestedDueDate)}</dd>
      <dt>納期</dt><dd>${c.dueDate ? date(c.dueDate) : h`<span class="muted">回答待ち</span>`}</dd>
      <dt>ご注文番号</dt><dd>${c.orderNo || '—'}</dd></dl></div>
    <div class="card"><h3 style="margin-top:0">お見積</h3>
    ${table(c.quotes, [
      { label: '見積番号', get: (q) => q.displayNo },
      { label: '発行日', get: (q) => date(q.issueDate) },
      { label: '有効期限', get: (q) => date(q.validUntil) },
      { label: '金額（税込）', cls: 'num', get: (q) => yen(q.totalAmount) },
      { label: '状態', get: (q) => QUOTE_STATUS[q.status] ?? q.status },
      { label: '', cls: 'right', get: (q) => h`<a class="btn small" href="${api.fileUrl(`/portal/quotes/${q.id}/pdf`)}" target="_blank">PDF</a>
        ${q.canAccept ? h` <button class="btn small primary" data-accept="${q.id}">承諾する（発注）</button>` : ''}` },
    ], 'お見積は準備中です。担当よりご連絡いたします。')}</div>
    <div class="card"><h3 style="margin-top:0">お届け・納品書</h3>
    ${table(c.shipments, [
      { label: '出荷番号', get: (s) => `${s.shipmentNo}${s.splitNo > 1 ? `（${s.splitNo}回目）` : ''}` },
      { label: '出荷日', get: (s) => date(s.shipmentDate) },
      { label: '数量', cls: 'num', get: (s) => num(s.quantity) },
      { label: '残数', cls: 'num', get: (s) => num(s.remainingAfter) },
      { label: '次回予定', get: (s) => date(s.nextScheduledDate) },
      { label: '配送', get: (s) => h`${s.carrierName ?? ''} ${s.trackingNo ?? ''}` },
      { label: '納品書', get: (s) => (s.deliveryNoteId
        ? h`<a class="btn small" href="${api.fileUrl(`/portal/delivery-notes/${s.deliveryNoteId}/file`)}" target="_blank">ダウンロード</a>` : '—') },
    ], 'まだ出荷はありません。')}</div>`;

  el.querySelectorAll('[data-accept]').forEach((b) => {
    b.onclick = () => {
      const q = c.quotes.find((x) => String(x.id) === b.dataset.accept);
      modal(`見積 ${q.displayNo} を承諾する`, html`<p>金額 <b>${yen(q.totalAmount)}</b>（税込）でご発注いただけます。承諾後、担当営業が受注手続きを行います。</p>
        <label>貴社の発注番号<input name="customerPoNo"></label>
        <label>入稿データのファイル名<input name="dataFileName" placeholder="例：chirashi_v2.pdf"></label>
        <label>メッセージ<textarea name="message"></textarea></label>`, async (f) => {
        await run(() => api.post(`/portal/quotes/${q.id}/accept`, formData(f)), 'ご発注を承りました');
        reload();
      }, '承諾して発注する');
    };
  });
  el.querySelector('#reorder').onclick = () => {
    modal('同じ内容で再注文', html`<p class="muted">前回と同じ仕様で、新しく見積をご依頼します。</p>
      <label>数量<input type="number" name="quantity" min="1" value="${c.quantity}"></label>
      <label>ご希望納期 *<input type="date" name="requestedDueDate" required min="${addDays(today(), 1)}" value="${addDays(today(), 14)}"></label>
      <label>メッセージ<textarea name="message"></textarea></label>`, async (f) => {
      const r = await run(() => api.post(`/portal/cases/${c.id}/reorder`, formData(f)), '再注文を受け付けました');
      go(`/portal/cases/${r.id}`);
    }, '依頼する');
  };
});

// ---------------------------------------------------------------- 見積依頼
register('/portal/new', async ({ el }) => {
  const o = await api.get('/portal/options');
  const idName = (x) => ({ id: x, name: x });
  el.innerHTML = html`<h2>見積を依頼する</h2>
    <form class="card" id="req">
      <label>件名 *<input name="title" required maxlength="100" placeholder="例：新商品チラシ"></label>
      <div class="row">
        <label>商品の種類 *<select name="productTypeId" data-type="number" required>${options(o.productTypes)}</select></label>
        <label>数量 *<input type="number" name="quantity" min="1" required></label>
        <label>ご希望納期 *<input type="date" name="requestedDueDate" required min="${addDays(today(), 1)}" value="${addDays(today(), 14)}"></label>
      </div>
      <div class="row">
        <label>用紙<select name="paperItemId" data-type="number"><option value="">（おまかせ）</option>${options(o.papers)}</select></label>
        <label>仕上がりサイズ<select name="finishedSize"><option value="">（未定）</option>${options(o.finishedSizes.map(idName))}</select></label>
        <label>ページ数<input type="number" name="pageCount" min="1"></label>
      </div>
      <label>印刷仕様<input name="printSpec" placeholder="例：両面カラー"></label>
      ${o.processings.length ? h`<label>加工</label><div class="toolbar">${o.processings.map((p) =>
        h`<label style="margin:0"><input type="checkbox" data-proc="${p.id}"> ${p.name}</label>`)}</div>` : ''}
      <label>納品先<select name="deliveryAddressId" data-type="number"><option value="">（ご登録の住所）</option>${options(o.deliveryAddresses)}</select></label>
      <label>ご要望・メッセージ<textarea name="message" maxlength="2000"></textarea></label>
      <div class="actions"><a class="btn" href="#/portal">キャンセル</a><button class="btn primary">依頼する</button></div>
    </form>`;
  const form = el.querySelector('#req');
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = ev.submitter; if (btn) btn.disabled = true;
    try {
      const body = formData(form);
      const procs = [...form.querySelectorAll('[data-proc]')].filter((x) => x.checked).map((x) => Number(x.dataset.proc));
      if (procs.length) body.processingItemIds = procs;
      const r = await run(() => api.post('/portal/quote-requests', body), '見積のご依頼を受け付けました。担当よりお見積をお送りします。');
      go(`/portal/cases/${r.id}`);
    } catch { /* toast 済み */ } finally { if (btn) btn.disabled = false; }
  };
});

// ---------------------------------------------------------------- 請求書
register('/portal/invoices', async ({ el, query }) => {
  const page = Number(query.get('page') || 1);
  const res = await api.get('/portal/invoices', { page, pageSize: 20 });
  el.innerHTML = html`<h2>請求書</h2>
    ${table(res.items, [
      { label: '請求書番号', get: (i) => h`<a href="#/portal/invoices/${i.id}">${i.invoiceNo}</a>` },
      { label: '発行日', get: (i) => date(i.issueDate) },
      { label: 'お支払期限', get: (i) => date(i.dueDate) },
      { label: 'ご請求額', cls: 'num', get: (i) => yen(i.totalAmount) },
      { label: 'ご入金済み', cls: 'num', get: (i) => yen(i.paidAmount) },
      { label: '残高', cls: 'num', get: (i) => yen(i.balance) },
      { label: '状態', get: (i) => PAID_STATUS[i.paidStatus] ?? i.paidStatus },
      { label: '', cls: 'right', get: (i) => h`<a class="btn small" href="${api.fileUrl(`/portal/invoices/${i.id}/pdf`)}" target="_blank">PDF</a>` },
    ], '請求書はまだありません。')}
    ${pager(res)}`;
  el.querySelectorAll('[data-page]').forEach((b) => { b.onclick = () => go(`/portal/invoices?page=${b.dataset.page}`); });
});

register('/portal/invoices/:id', async ({ el, params }) => {
  const i = await api.get(`/portal/invoices/${params.id}`);
  el.innerHTML = html`<p><a href="#/portal/invoices">← 請求書</a></p>
    <div class="toolbar"><h2 style="margin:0">請求書 ${i.invoiceNo}</h2><span class="badge">${PAID_STATUS[i.paidStatus] ?? i.paidStatus}</span>
      <span class="spacer"></span><a class="btn primary" href="${api.fileUrl(`/portal/invoices/${i.id}/pdf`)}" target="_blank">PDF を開く</a></div>
    <div class="card"><dl class="props">
      <dt>宛名</dt><dd>${i.customerName}</dd>
      <dt>発行日</dt><dd>${date(i.issueDate)}</dd>
      <dt>対象期間</dt><dd>${i.periodFrom ? `${date(i.periodFrom)} ～ ${date(i.periodTo)}` : '—'}</dd>
      <dt>お支払期限</dt><dd>${date(i.dueDate)}</dd>
      <dt>登録番号</dt><dd>${i.registrationNo || '—'}</dd>
      <dt>小計（税抜）</dt><dd>${yen(i.subtotal)}</dd>
      <dt>消費税</dt><dd>${yen(i.taxAmount)}</dd>
      <dt>ご請求額</dt><dd><b>${yen(i.totalAmount)}</b></dd>
      <dt>ご入金済み</dt><dd>${yen(i.paidAmount)}</dd>
      <dt>残高</dt><dd>${yen(i.balance)}</dd></dl></div>
    <div class="card"><h3 style="margin-top:0">明細</h3>
    ${table(i.lines, [
      { label: 'No', cls: 'num', get: (l) => l.lineNo },
      { label: '取引日', get: (l) => date(l.transactionDate) },
      { label: '内容', get: (l) => l.description },
      { label: '数量', cls: 'num', get: (l) => h`${num(l.quantity)} ${l.unit ?? ''}` },
      { label: '金額', cls: 'num', get: (l) => yen(l.amount) },
      { label: '税率', cls: 'num', get: (l) => `${l.taxRate}%` },
    ])}
    <h3>税率ごとの内訳</h3>
    ${table(i.taxSummaries, [
      { label: '税率', get: (s) => `${s.taxRate}%` },
      { label: '対象額', cls: 'num', get: (s) => yen(s.taxableAmount) },
      { label: '消費税', cls: 'num', get: (s) => yen(s.taxAmount) },
    ])}</div>`;
});

