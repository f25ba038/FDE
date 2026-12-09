// PrintLink — 案件詳細（SCR-021）・見積作成（SCR-030）・承認待ち一覧（SCR-031）
import { register, menu, go, reload } from '../app.js';
import { api } from '../api.js';
import {
  html, h, raw, table, modal, run, toast, options, badge, yen, num, date, dateTime, today, addDays, errorText,
} from '../ui.js';

// ---------------- 表示用の対応表 ----------------
const QUOTE_STATUS = {
  DRAFT: '下書き', PENDING_APPROVAL: '承認待ち', APPROVED: '承認済', SENT: '送付済', ACCEPTED: '顧客承諾',
  ORDERED: '受注済', EXPIRED: '期限切れ', SUPERSEDED: '旧版', LOST: '失注',
};
const APPROVAL_STATUS = { NOT_REQUIRED: '不要', PENDING: '承認待ち', APPROVED: '承認', REJECTED: '差戻し' };
const INQUIRY_STATUS = { OPEN: '回答待ち', ANSWERED: '回答済', CANCELLED: '取消' };
const ANSWER = { AVAILABLE: '希望納期で対応可', ALTERNATIVE: '別納期を提案' };
const SOURCE = { PORTAL: 'ポータル', EMAIL: 'メール', PHONE: '電話', FAX: 'FAX', OTHER: 'その他' };
const RES_STATUS = { TENTATIVE: '仮押さえ', CONFIRMED: '確定', IN_PROGRESS: '作業中', DONE: '完了', RELEASED: '解放', CANCELLED: '取消' };
const WO_STATUS = { ISSUED: '発行済', IN_PROGRESS: '作業中', COMPLETED: '完了', CANCELLED: '取消' };
const WO_KIND = { NORMAL: '通常', REPRINT: '刷り直し', REMAINDER: '残数' };
const ACTIVE_QUOTE = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SENT', 'ACCEPTED'];
const TABS = [
  ['overview', '概要'], ['due', '納期確認'], ['quotes', '見積'], ['order', '受注・進捗'], ['history', '履歴'], ['files', '添付'],
];

const sourceOptions = (v) => options(Object.entries(SOURCE), v, (x) => x[0], (x) => x[1]);
const sel = (label, name, opts, extra = '') => h`<label>${label}<select name="${name}" ${raw(extra)}>${opts}</select></label>`;
const confirmModal = (title, message, fn, label = '実行') => modal(title, html`<p>${message}</p>`, fn, label);
const wideModal = (w) => { w.querySelector('.modal').style.width = 'min(1100px, 96vw)'; return w; };
const lnk = (path, text) => h`<a href="#${path}">${text}</a>`;
/** 同じ URL なら再描画、違えば移動（go だけだと同じ URL で再描画されない） */
const nav = (path) => (location.hash === '#' + path ? reload() : go(path));

// ================= 案件詳細 =================
register('/cases/:id', async ({ params, query, el, me }) => {
  const id = Number(params.id);
  const tab = TABS.some(([k]) => k === query.get('tab')) ? query.get('tab') : 'overview';
  const c = await api.get(`/cases/${id}`);
  const acts = new Set(c.allowedActions || []);
  const tabPath = (k, extra = '') => `/cases/${id}?tab=${k}${extra}`;

  el.innerHTML = html`
    <div class="toolbar"><a href="#/cases">← 案件一覧</a></div>
    <div class="toolbar">
      <h2 style="margin:0">${c.caseNo} ${c.title}</h2> ${badge(c.status)}
      ${c.isReorder ? h`<span class="badge">リピート</span>` : ''}
      <span class="spacer"></span>
      ${acts.has('EDIT') ? h`<button class="btn" data-act="edit">編集</button>` : ''}
      ${acts.has('COPY') ? h`<button class="btn" data-act="copy">複製</button>` : ''}
      ${acts.has('LOSE') ? h`<button class="btn danger" data-act="lose">失注</button>` : ''}
      ${acts.has('CANCEL') ? h`<button class="btn danger" data-act="cancel">取消</button>` : ''}
    </div>
    <p class="muted">顧客 ${c.customerCode} ${c.customerName} ｜ ${num(c.quantity)}部 ｜
      希望 ${date(c.requestedDueDate)} 回答 ${date(c.answeredDueDate)} 確定 ${date(c.confirmedDueDate)}
      ${c.copiedFromCaseId ? h` ｜ 複製元 ${lnk(`/cases/${c.copiedFromCaseId}`, '#' + c.copiedFromCaseId)}` : ''}</p>
    ${c.lostReason ? h`<div class="notice">失注理由：${c.lostReason}</div>` : ''}
    <nav class="tabs">${TABS.map(([k, l]) => h`<a href="#${tabPath(k)}" class="${k === tab ? 'on' : ''}">${l}</a>`)}</nav>
    <div id="tab"><p class="loading">読み込み中…</p></div>`;

  el.querySelector('[data-act="edit"]')?.addEventListener('click', () => editCase(c));
  el.querySelector('[data-act="copy"]')?.addEventListener('click', () => copyCase(c));
  el.querySelector('[data-act="lose"]')?.addEventListener('click', () => closeCase(c, 'lose'));
  el.querySelector('[data-act="cancel"]')?.addEventListener('click', () => closeCase(c, 'cancel'));

  const box = el.querySelector('#tab');
  const ctx = { c, acts, me, query, box, tabPath };
  const renderers = { overview: tabOverview, due: tabDue, quotes: tabQuotes, order: tabOrder, history: tabHistory, files: tabFiles };
  try {
    await renderers[tab](ctx);
  } catch (e) {
    box.innerHTML = html`<div class="error-box"><b>表示できませんでした</b><p>${errorText(e)}</p></div>`;
  }
});

// ---- 概要 ----
async function tabOverview({ c, acts, box, tabPath }) {
  const next = [];
  if (acts.has('REQUEST_DUE_DATE') && !c.openInquiry) next.push(h`<a class="btn" href="#${tabPath('due')}">納期確認を依頼</a>`);
  if (acts.has('CREATE_QUOTE')) next.push(h`<a class="btn primary" href="#${tabPath('quotes', '&new=1')}">見積を作成</a>`);
  if (acts.has('CREATE_QUOTE_REVISION')) next.push(h`<a class="btn" href="#${tabPath('quotes')}">見積を確認・改版</a>`);
  if (acts.has('REGISTER_ORDER')) next.push(h`<a class="btn primary" href="#${tabPath('order')}">受注登録</a>`);
  if (c.order) next.push(h`<a class="btn" href="#${tabPath('order')}">進捗を見る</a>`);
  box.innerHTML = html`<div class="row" style="align-items:flex-start">
    <div class="card" style="flex:2 1 420px"><h3 style="margin-top:0">案件情報</h3><dl class="props">
      <dt>案件番号</dt><dd>${c.caseNo}</dd>
      <dt>顧客</dt><dd>${c.customerCode} ${c.customerName}</dd>
      <dt>受付日</dt><dd>${date(c.receivedDate)}（${SOURCE[c.source] ?? c.source}）</dd>
      <dt>件名</dt><dd>${c.title}</dd>
      <dt>商品区分</dt><dd>${c.productTypeName}</dd>
      <dt>部数</dt><dd>${num(c.quantity)}</dd>
      <dt>用紙</dt><dd>${c.paperName ?? '—'}</dd>
      <dt>サイズ</dt><dd>${c.finishedSize ?? '—'}</dd>
      <dt>仕様</dt><dd>${c.printSpec ?? '—'}${c.pageCount ? ` ${c.pageCount}P` : ''}</dd>
      <dt>加工</dt><dd>${c.processings.map((p) => p.name).join('、') || '—'}</dd>
      <dt>仕様メモ</dt><dd>${c.specNote ?? '—'}</dd>
      <dt>希望納期</dt><dd>${date(c.requestedDueDate)}</dd>
      <dt>回答納期</dt><dd>${date(c.answeredDueDate)}</dd>
      <dt>確定納期</dt><dd>${date(c.confirmedDueDate)}</dd>
      <dt>納品先</dt><dd>${c.deliveryAddressName ?? '—'}</dd>
      <dt>営業担当</dt><dd>${c.salesUserName ?? '—'}</dd>
      <dt>制作担当</dt><dd>${c.productionUserName ?? '—'}</dd>
      <dt>顧客側の番号</dt><dd>${c.customerReference ?? '—'}</dd>
      <dt>備考</dt><dd>${c.note ?? '—'}</dd>
      <dt>最新見積</dt><dd>${c.currentQuote ? h`${c.currentQuote.quoteNo}-${c.currentQuote.revision} ${badge(c.currentQuote.status, QUOTE_STATUS)} ${yen(c.currentQuote.totalAmount)}（有効期限 ${date(c.currentQuote.validUntil)}）` : '—'}</dd>
      <dt>受注</dt><dd>${c.order ? `${c.order.orderNo}（${num(c.order.quantity)}部・確定納期 ${date(c.order.confirmedDueDate)}）` : '—'}</dd>
    </dl></div>
    <div class="card" style="flex:1 1 220px"><h3 style="margin-top:0">次の操作</h3>
      ${next.length ? h`<div style="display:flex;flex-direction:column;gap:8px">${next}</div>` : h`<p class="muted">この状態でできる操作はありません。</p>`}
      ${c.openInquiry ? h`<p class="notice" style="margin-top:12px">納期確認の回答待ち（希望 ${date(c.openInquiry.requestedDueDate)}）</p>` : ''}
    </div></div>
    <div class="card"><h3 style="margin-top:0">工程の予約</h3>${reservationTable(c.reservations)}</div>`;
}

function reservationTable(list) {
  return table(list, [
    { label: '設備', get: (r) => r.equipmentName },
    { label: '工程', get: (r) => r.processType },
    { label: '予定', get: (r) => `${dateTime(r.plannedStart)} 〜 ${dateTime(r.plannedEnd)}` },
    { label: '状態', get: (r) => RES_STATUS[r.status] ?? r.status },
    { label: '仮押さえ期限', get: (r) => date(r.holdExpiresOn) },
    { label: '担当', get: (r) => r.assigneeUserName ?? '—' },
  ], '工程の予約はありません');
}

// ---- 納期確認 ----
async function tabDue({ c, acts, box }) {
  const { items } = await api.get('/due-date-inquiries', { caseId: c.id, pageSize: 100 });
  const canRequest = acts.has('REQUEST_DUE_DATE') && !items.some((i) => i.status === 'OPEN');
  box.innerHTML = html`
    <div class="toolbar"><span class="muted">制作に納期を問い合わせます。回答は制作担当が行い、結果がここに表示されます。</span><span class="spacer"></span>
      ${canRequest ? h`<button class="btn primary" id="req">納期確認を依頼</button>` : ''}</div>
    ${table(items, [
      { label: '依頼日時', get: (i) => dateTime(i.createdAt) },
      { label: '依頼者', get: (i) => i.requestedByName },
      { label: '希望納期', get: (i) => date(i.requestedDueDate) },
      { label: '依頼メモ', get: (i) => i.message ?? '' },
      { label: '状態', get: (i) => h`<span class="badge">${INQUIRY_STATUS[i.status] ?? i.status}</span>` },
      { label: '回答', get: (i) => (i.answer ? ANSWER[i.answer] ?? i.answer : '—') },
      { label: '回答納期', get: (i) => h`<b>${date(i.answeredDueDate)}</b>` },
      { label: '回答メモ', get: (i) => i.answerMessage ?? '' },
      { label: '回答者・日時', get: (i) => (i.answeredAt ? `${i.answeredByName ?? ''} ${dateTime(i.answeredAt)}` : '—') },
    ], '納期確認はまだありません')}
    <h3>工程の予約（回答時の仮押さえ）</h3>${reservationTable(c.reservations)}`;
  box.querySelector('#req')?.addEventListener('click', () => {
    modal('納期確認を依頼', html`
      <label>希望納期<input type="date" name="requestedDueDate" required value="${c.requestedDueDate ?? ''}"></label>
      <label>制作へのメッセージ（任意）<textarea name="message" maxlength="1000"></textarea></label>`,
    async (f) => {
      const body = { requestedDueDate: f.requestedDueDate.value };
      if (f.message.value.trim()) body.message = f.message.value.trim();
      await run(() => api.post(`/cases/${c.id}/due-date-inquiries`, body), '納期確認を依頼しました');
      reload();
    }, '依頼する');
  });
}

// ---- 見積 ----
async function tabQuotes(ctx) {
  const { c, acts, query, box, tabPath } = ctx;
  const { items } = await api.get('/quotes', { caseId: c.id, pageSize: 100 });
  const hasActive = items.some((q) => ACTIVE_QUOTE.includes(q.status));
  const canCreate = acts.has('CREATE_QUOTE') || (acts.has('CREATE_QUOTE_REVISION') && !hasActive);
  const selId = Number(query.get('quote')) || items[0]?.id;
  const q = selId ? await api.get(`/quotes/${selId}`) : null;

  box.innerHTML = html`
    <div class="toolbar"><span class="spacer"></span>
      ${canCreate ? h`<button class="btn primary" id="newq">見積を作成</button>` : ''}</div>
    ${table(items, [
      { label: '見積番号', get: (x) => h`<a href="#${tabPath('quotes', '&quote=' + x.id)}">${x.displayNo}</a>${x.id === selId ? ' ◀' : ''}` },
      { label: '状態', get: (x) => badge(x.status, QUOTE_STATUS) },
      { label: '発行日', get: (x) => date(x.issueDate) },
      { label: '有効期限', get: (x) => date(x.validUntil) },
      { label: '値引承認', get: (x) => APPROVAL_STATUS[x.approvalStatus] ?? x.approvalStatus },
      { label: '税込合計', get: (x) => yen(x.totalAmount), cls: 'num' },
    ], '見積はまだありません')}
    <div id="qd"></div>`;
  box.querySelector('#newq')?.addEventListener('click', () => quoteEditor(c, null));
  if (query.get('new') === '1' && canCreate && !q) quoteEditor(c, null);
  if (q) renderQuote(box.querySelector('#qd'), c, q, acts);
}

function renderQuote(el, c, q, caseActs) {
  const a = new Set(q.allowedActions || []);
  const canOrder = a.has('REGISTER_ORDER') && caseActs.has('REGISTER_ORDER');
  el.innerHTML = html`<div class="card" style="margin-top:12px">
    <div class="toolbar"><h3 style="margin:0">見積 ${q.displayNo}（第${q.revision}版）</h3> ${badge(q.status, QUOTE_STATUS)}
      <span class="spacer"></span>
      <a class="btn" target="_blank" href="${api.fileUrl(`/quotes/${q.id}/pdf`)}">PDF${q.sentAt ? '' : '（プレビュー）'}</a>
      ${a.has('EDIT') ? h`<button class="btn" data-q="edit">編集</button>` : ''}
      ${a.has('REQUEST_APPROVAL') ? h`<button class="btn primary" data-q="request">承認を依頼</button>` : ''}
      ${a.has('APPROVE') ? h`<button class="btn primary" data-q="approve">承認</button>` : ''}
      ${a.has('REJECT') ? h`<button class="btn danger" data-q="reject">差戻し</button>` : ''}
      ${a.has('SEND') ? h`<button class="btn primary" data-q="send">送付</button>` : ''}
      ${a.has('REVISE') ? h`<button class="btn" data-q="revise">改版</button>` : ''}
      ${canOrder ? h`<button class="btn primary" data-q="order">受注登録</button>` : ''}
    </div>
    <dl class="props">
      <dt>発行日</dt><dd>${date(q.issueDate)}</dd><dt>有効期限</dt><dd>${date(q.validUntil)}</dd>
      <dt>回答納期</dt><dd>${date(q.answeredDueDate)}</dd><dt>作成者</dt><dd>${q.issuedByName}</dd>
      <dt>値引承認</dt><dd>${APPROVAL_STATUS[q.approvalStatus] ?? q.approvalStatus}${q.approvedByName ? `（${q.approvedByName} ${dateTime(q.approvedAt)}）` : ''}</dd>
      <dt>送付日時</dt><dd>${dateTime(q.sentAt)}</dd><dt>顧客承諾</dt><dd>${dateTime(q.acceptedAt)}</dd>
      <dt>備考</dt><dd>${q.note ?? '—'}</dd>
    </dl>
    <h3>明細</h3>
    ${table(q.lines, [
      { label: 'No', get: (l) => l.lineNo },
      { label: '品名', get: (l) => l.itemName },
      { label: '仕様', get: (l) => l.spec ?? '' },
      { label: '数量', get: (l) => num(l.quantity), cls: 'num' },
      { label: '単位', get: (l) => l.unit },
      { label: '単価', get: (l) => num(l.unitPrice), cls: 'num' },
      { label: '金額', get: (l) => num(l.amount), cls: 'num' },
    ])}
    ${totalsBlock(q)}
    ${q.approvals.length ? h`<h3>承認の履歴</h3>${table(q.approvals, [
      { label: '依頼', get: (x) => `${x.requestedByName} ${dateTime(x.requestedAt)}` },
      { label: '依頼コメント', get: (x) => x.requestComment ?? '' },
      { label: '結果', get: (x) => (x.decision ? APPROVAL_STATUS[x.decision] ?? x.decision : '未決') },
      { label: '判断者', get: (x) => (x.decidedByName ? `${x.decidedByName} ${dateTime(x.decidedAt)}` : '—') },
      { label: 'コメント', get: (x) => x.decisionComment ?? '' },
    ])}` : ''}
  </div>`;

  const on = (k, fn) => el.querySelector(`[data-q="${k}"]`)?.addEventListener('click', fn);
  const goQuote = (id) => go(`/cases/${c.id}?tab=quotes&quote=${id}`);
  on('edit', () => quoteEditor(c, q));
  on('request', () => modal('値引きの承認を依頼', html`<p>値引額 ${yen(q.discountAmount)}（理由：${q.discountReason ?? '—'}）</p>
      <label>コメント（任意）<textarea name="comment" maxlength="1000"></textarea></label>`, async (f) => {
    await run(() => api.post(`/quotes/${q.id}/request-approval`, { version: q.version, ...(f.comment.value.trim() ? { comment: f.comment.value.trim() } : {}) }), '承認を依頼しました');
    reload();
  }, '依頼する'));
  on('approve', () => approveDialog(q.id, 'approve', reload));
  on('reject', () => approveDialog(q.id, 'reject', reload));
  on('send', () => confirmModal('見積を送付', `見積 ${q.displayNo}（${yen(q.totalAmount)}）を顧客に送付します。送付後は内容を変更できません。`, async () => {
    await run(() => api.post(`/quotes/${q.id}/send`, { version: q.version }), '見積を送付しました');
    reload();
  }, '送付する'));
  on('revise', () => confirmModal('見積を改版', `見積 ${q.displayNo} をもとに新しい版（下書き）を作ります。今の版は旧版になります。`, async () => {
    const nq = await run(() => api.post(`/quotes/${q.id}/revise`, { version: q.version }), '新しい版を作りました');
    goQuote(nq.id);
  }, '改版する'));
  on('order', () => orderDialog(c, q));
}

function totalsBlock(q) {
  return h`<dl class="props" style="max-width:420px;margin-left:auto;margin-top:12px">
    <dt>小計</dt><dd class="num">${yen(q.subtotal)}</dd>
    <dt>値引額</dt><dd class="num">${yen(q.discountAmount)}${q.discountReason ? h`<div class="muted small">${q.discountReason}</div>` : ''}</dd>
    <dt>税抜合計</dt><dd class="num">${yen(q.taxableAmount)}</dd>
    <dt>消費税(${Math.round((q.taxRate ?? 0) * (q.taxRate < 1 ? 100 : 1))}%)</dt><dd class="num">${yen(q.taxAmount)}</dd>
    <dt><b>税込合計</b></dt><dd class="num"><b>${yen(q.totalAmount)}</b></dd>
    <dt>見込原価</dt><dd class="num">${yen(q.estimatedCost)}</dd>
    <dt>粗利見込</dt><dd class="num">${q.estimatedCost == null ? '—' : yen(q.taxableAmount - q.estimatedCost)}（社内のみ）</dd>
  </dl>`;
}

/** 承認・差戻し（承認待ち一覧からも使う）。version は最新を取り直す */
async function approveDialog(quoteId, kind, after) {
  const q = await run(() => api.get(`/quotes/${quoteId}`));
  const isApprove = kind === 'approve';
  modal(isApprove ? '値引きを承認' : '値引きを差戻し', html`
    <p>見積 ${q.displayNo} ／ ${q.customerName}<br>小計 ${yen(q.subtotal)} ／ 値引額 <b>${yen(q.discountAmount)}</b> ／ 税込合計 ${yen(q.totalAmount)}<br>
    値引理由：${q.discountReason ?? '—'}</p>
    <label>${isApprove ? 'コメント（任意）' : '差戻し理由（必須）'}<textarea name="comment" maxlength="1000" ${isApprove ? '' : raw('required')}></textarea></label>`,
  async (f) => {
    const body = { version: q.version };
    if (f.comment.value.trim()) body.comment = f.comment.value.trim();
    await run(() => api.post(`/quotes/${q.id}/${kind}`, body), isApprove ? '承認しました' : '差し戻しました');
    after();
  }, isApprove ? '承認する' : '差し戻す');
}

// ---- 見積の作成・編集（SCR-030） ----
async function quoteEditor(c, q) {
  const { items } = await run(() => api.get('/items'));
  const issue = q?.issueDate ?? today();
  const lines = q ? q.lines.map((l) => ({ ...l })) : [{ itemId: null, itemName: '', spec: '', quantity: c.quantity, unit: '', unitPrice: null }];
  const itemOpt = (v) => h`<option value="">（品目なし・自由入力）</option>${options(items, v, (x) => x.id, (x) => `${x.itemCode} ${x.name}${x.currentUnitPrice != null ? `（${x.currentUnitPrice}円/${x.unit}）` : ''}`)}`;
  const lineRow = (l) => h`<tr>
    <td><select data-f="itemId" style="min-width:200px">${itemOpt(l.itemId ?? '')}</select>
      <input data-f="itemName" placeholder="品名（品目なしのとき必須）" value="${l.itemId ? '' : l.itemName ?? ''}" maxlength="200"></td>
    <td><input data-f="spec" value="${l.spec ?? ''}" maxlength="500" placeholder="空欄＝品目の仕様"></td>
    <td><input data-f="quantity" type="number" min="1" required value="${l.quantity ?? ''}" style="width:90px"></td>
    <td><input data-f="unit" value="${l.itemId ? '' : l.unit ?? ''}" maxlength="20" style="width:60px" placeholder="単位"></td>
    <td><input data-f="unitPrice" type="number" min="0" value="${l.unitPrice ?? ''}" style="width:100px" placeholder="空欄＝単価表"></td>
    <td class="num" data-amount>—</td>
    <td><button type="button" class="btn small danger" data-del>削除</button></td></tr>`;

  const w = wideModal(modal(q ? `見積 ${q.displayNo} を編集` : '見積を作成', html`
    <div class="row">
      <label>発行日<input type="date" name="issueDate" required value="${issue}"></label>
      <label>有効期限（空欄＝既定日数）<input type="date" name="validUntil" value="${q?.validUntil ?? ''}"></label>
      <label>値引額（円）<input type="number" name="discountAmount" min="0" value="${q?.discountAmount ?? 0}"></label>
      <label>値引理由<input name="discountReason" maxlength="500" value="${q?.discountReason ?? ''}"></label>
    </div>
    <p class="muted small">案件：${c.title} ${num(c.quantity)}部 ／ 回答納期 ${date(c.answeredDueDate)}。値引きがあると送付前に承認が必要です。金額はサーバーで計算します。</p>
    <table class="tbl"><thead><tr><th>品目</th><th>仕様</th><th>数量</th><th>単位</th><th>単価</th><th>金額</th><th></th></tr></thead>
      <tbody id="lines">${lines.map(lineRow)}</tbody></table>
    <div class="toolbar" style="margin-top:8px"><button type="button" class="btn small" id="addLine">＋行を追加</button>
      <button type="button" class="btn small" id="calc">再計算</button><span class="spacer"></span></div>
    <div id="calcOut" class="muted">—</div>
    <label>備考<textarea name="note" maxlength="1000">${q?.note ?? ''}</textarea></label>`,
  async (f) => {
    const body = collect(f);
    if (q) {
      await run(() => api.patch(`/quotes/${q.id}`, { ...body, version: q.version }), '見積を保存しました');
      nav(`/cases/${c.id}?tab=quotes&quote=${q.id}`);
    } else {
      const nq = await run(() => api.post(`/cases/${c.id}/quotes`, body), '見積を作成しました');
      nav(`/cases/${c.id}?tab=quotes&quote=${nq.id}`);
    }
  }, q ? '下書き保存' : '作成（下書き保存）'));

  const form = w.querySelector('form');
  const tbody = w.querySelector('#lines');
  const out = w.querySelector('#calcOut');

  function readLines() {
    return [...tbody.querySelectorAll('tr')].map((tr) => {
      const v = (k) => tr.querySelector(`[data-f="${k}"]`).value.trim();
      const l = { quantity: Number(v('quantity')) };
      if (v('itemId')) {
        l.itemId = Number(v('itemId'));
        if (v('itemName')) l.itemName = v('itemName');
        if (v('unit')) l.unit = v('unit');
      } else {
        l.itemId = null;
        l.itemName = v('itemName');
        l.unit = v('unit');
      }
      if (v('spec')) l.spec = v('spec');
      if (v('unitPrice') !== '') l.unitPrice = Number(v('unitPrice'));
      return l;
    });
  }
  function collect(f) {
    const discountAmount = Number(f.discountAmount.value || 0);
    const body = { issueDate: f.issueDate.value, discountAmount, lines: readLines() };
    if (f.validUntil.value) body.validUntil = f.validUntil.value;
    if (discountAmount > 0 && f.discountReason.value.trim()) body.discountReason = f.discountReason.value.trim();
    if (f.note.value.trim()) body.note = f.note.value.trim();
    return body;
  }
  let timer = null;
  let seq = 0;
  async function calc() {
    const body = collect(form);
    if (!body.issueDate || body.lines.some((l) => !(l.quantity >= 1))) { out.textContent = '数量を入力すると計算します。'; return; }
    const my = ++seq;
    try {
      const r = await api.post('/quotes/calculate', { issueDate: body.issueDate, discountAmount: body.discountAmount, discountReason: body.discountReason, lines: body.lines });
      if (my !== seq) return;
      [...tbody.querySelectorAll('tr')].forEach((tr, i) => {
        const cl = r.lines[i]; if (!cl) return;
        tr.querySelector('[data-amount]').textContent = `${num(cl.amount)}`;
        const up = tr.querySelector('[data-f="unitPrice"]');
        up.placeholder = `単価表 ${num(cl.unitPrice)}`;
      });
      out.innerHTML = html`${totalsBlock(r)}
        ${r.approvalRequired ? h`<p class="notice">値引きがあるため、送付の前に承認が必要です。</p>` : ''}
        ${r.warnings?.length ? h`<ul class="small">${r.warnings.map((m) => h`<li>${m}</li>`)}</ul>` : ''}`;
    } catch (e) {
      if (my === seq) out.innerHTML = html`<span style="color:var(--ng)">${errorText(e)}</span>`;
    }
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(calc, 400); };
  function bindRow(tr) {
    tr.querySelector('[data-del]').onclick = () => { if (tbody.children.length > 1) { tr.remove(); schedule(); } };
  }
  [...tbody.querySelectorAll('tr')].forEach(bindRow);
  w.querySelector('#addLine').onclick = () => {
    if (tbody.children.length >= 15) { toast('明細は15行までです。', 'error'); return; }
    tbody.insertAdjacentHTML('beforeend', html`${lineRow({ itemId: null, quantity: c.quantity })}`);
    bindRow(tbody.lastElementChild);
  };
  w.querySelector('#calc').onclick = calc;
  form.addEventListener('input', schedule);
  form.addEventListener('change', schedule);
  calc();
}

// ---- 受注登録 ----
async function orderDialog(c, q) {
  const { items: addrs } = await run(() => api.get(`/customers/${c.customerId}/delivery-addresses`));
  const active = addrs.filter((a) => a.isActive);
  const defAddr = c.deliveryAddressId ?? active.find((a) => a.isDefault)?.id ?? active[0]?.id;
  modal(`受注登録（見積 ${q.displayNo}）`, html`
    <p>見積 ${q.displayNo} ${badge(q.status, QUOTE_STATUS)} 税込 ${yen(q.totalAmount)} ／ ${num(c.quantity)}部</p>
    <div class="row">
      <label>受注日<input type="date" name="orderDate" required value="${today()}"></label>
      ${sel('受注経路', 'orderChannel', sourceOptions(q.status === 'ACCEPTED' ? 'PORTAL' : c.source))}
    </div>
    <div class="row">
      <label>確定納期<input type="date" name="confirmedDueDate" required value="${c.answeredDueDate ?? q.answeredDueDate ?? c.requestedDueDate ?? ''}"></label>
      ${sel('納品先', 'deliveryAddressId', options(active, defAddr, (a) => a.id, (a) => `${a.name}${a.isDefault ? '（既定）' : ''}`), 'required')}
    </div>
    <div class="row">
      <label>顧客の注文番号<input name="customerPoNo" maxlength="100" value="${c.customerReference ?? ''}"></label>
      <label>入稿データのファイル名<input name="dataFileName" maxlength="255"></label>
    </div>
    <label>備考<textarea name="note" maxlength="1000"></textarea></label>
    ${active.length ? '' : h`<p class="error-box">この顧客に納品先が登録されていません。顧客マスタで登録してください。</p>`}`,
  async (f) => {
    const body = {
      quoteId: q.id, quoteVersion: q.version, orderDate: f.orderDate.value, orderChannel: f.orderChannel.value,
      confirmedDueDate: f.confirmedDueDate.value, deliveryAddressId: Number(f.deliveryAddressId.value),
    };
    for (const k of ['customerPoNo', 'dataFileName', 'note']) if (f[k].value.trim()) body[k] = f[k].value.trim();
    await run(() => api.post('/orders', body), '受注を登録しました');
    nav(`/cases/${c.id}?tab=order`);
  }, '受注を登録');
}

// ---- 受注・進捗 ----
async function tabOrder({ c, acts, box }) {
  if (!c.order) {
    const all = await api.get('/quotes', { caseId: c.id, pageSize: 100 });
    const items = all.items.filter((x) => x.status === 'SENT' || x.status === 'ACCEPTED');
    box.innerHTML = html`<p class="muted">まだ受注登録されていません。送付済み・顧客承諾済みの見積から受注を登録します。</p>
      ${table(items, [
        { label: '見積番号', get: (x) => x.displayNo },
        { label: '状態', get: (x) => badge(x.status, QUOTE_STATUS) },
        { label: '有効期限', get: (x) => date(x.validUntil) },
        { label: '税込合計', get: (x) => yen(x.totalAmount), cls: 'num' },
        { label: '', get: (x) => (acts.has('REGISTER_ORDER') ? h`<button class="btn small primary" data-order="${x.id}">受注登録</button>` : '') },
      ], '受注登録できる見積（送付済み・顧客承諾）がありません')}`;
    box.querySelectorAll('[data-order]').forEach((b) => {
      b.onclick = async () => orderDialog(c, await run(() => api.get(`/quotes/${b.dataset.order}`)));
    });
    return;
  }
  const [o, p, wo] = await Promise.all([
    api.get(`/orders/${c.order.id}`),
    api.get(`/orders/${c.order.id}/progress`),
    api.get('/work-orders', { orderId: c.order.id, pageSize: 100 }).catch(() => ({ items: [] })),
  ]);
  const pct = p.orderedQuantity ? Math.min(100, Math.round((p.shippedQuantityTotal / p.orderedQuantity) * 100)) : 0;
  box.innerHTML = html`
    <div class="grid">
      <div class="kpi"><div class="l">受注部数</div><div class="v">${num(p.orderedQuantity)}</div></div>
      <div class="kpi"><div class="l">良品累計</div><div class="v">${num(p.goodQuantityTotal)}</div></div>
      <div class="kpi"><div class="l">不良累計</div><div class="v">${num(p.defectQuantityTotal)}</div></div>
      <div class="kpi"><div class="l">出荷済み（${pct}%）</div><div class="v">${num(p.shippedQuantityTotal)}</div></div>
      <div class="kpi"><div class="l">残数</div><div class="v">${num(p.remainingQuantity)}</div></div>
      <div class="kpi"><div class="l">出荷可能</div><div class="v">${num(p.shippableQuantity)}</div></div>
      <div class="kpi"><div class="l">次回予定日</div><div class="v" style="font-size:18px">${date(p.nextScheduledDate)}</div></div>
    </div>
    <div class="card" style="margin-top:16px"><h3 style="margin-top:0">受注 ${o.orderNo}</h3><dl class="props">
      <dt>受注日</dt><dd>${date(o.orderDate)}（${SOURCE[o.orderChannel] ?? o.orderChannel}）</dd>
      <dt>見積</dt><dd>${o.quoteDisplayNo}</dd>
      <dt>顧客の注文番号</dt><dd>${o.customerPoNo ?? '—'}</dd>
      <dt>部数</dt><dd>${num(o.quantity)}</dd>
      <dt>確定納期</dt><dd>${date(o.confirmedDueDate)}</dd>
      <dt>納品先</dt><dd>${o.deliveryAddressName}</dd>
      <dt>入稿データ</dt><dd>${o.dataFileName ?? '—'}</dd>
      <dt>金額</dt><dd>税抜 ${yen(o.taxableAmount)} ／ 消費税 ${yen(o.taxAmount)} ／ 税込 <b>${yen(o.totalAmount)}</b></dd>
      <dt>備考</dt><dd>${o.note ?? '—'}</dd>
    </dl></div>
    <div class="card"><h3 style="margin-top:0">作業指示</h3>${table(wo.items, [
      { label: '番号', get: (w) => w.workOrderNo },
      { label: '種別', get: (w) => WO_KIND[w.kind] ?? w.kind },
      { label: '状態', get: (w) => WO_STATUS[w.status] ?? w.status },
      { label: '発行日', get: (w) => date(w.issueDate) },
      { label: '指示部数', get: (w) => num(w.instructedQuantity), cls: 'num' },
      { label: '良品', get: (w) => num(w.goodQuantityTotal), cls: 'num' },
      { label: '不良', get: (w) => num(w.defectQuantityTotal), cls: 'num' },
      { label: '担当', get: (w) => w.productionUserName ?? '—' },
    ], '作業指示はまだありません（制作が発行します）')}</div>
    <div class="card"><h3 style="margin-top:0">工程の予約</h3>${reservationTable(c.reservations)}</div>`;
}

// ---- 履歴・コメント ----
async function tabHistory({ c, box }) {
  const { items } = await api.get(`/cases/${c.id}/activities`);
  box.innerHTML = html`
    <form class="card" id="cm"><label>コメント<textarea name="message" required maxlength="2000" placeholder="社内向けのメモ・やり取り"></textarea></label>
      <div class="actions" style="margin-top:0"><button class="btn primary">投稿</button></div></form>
    ${items.length ? h`<ul class="timeline">${items.map((a) => h`<li><span class="muted small">${dateTime(a.createdAt)} ${a.actorUserName ?? 'システム'}</span>
      ${a.type === 'COMMENT' ? h`<span class="badge">コメント</span>` : ''}<div>${a.message}</div></li>`)}</ul>` : h`<p class="empty">履歴はありません</p>`}`;
  const f = box.querySelector('#cm');
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const message = f.message.value.trim();
    if (!message) return;
    await run(() => api.post(`/cases/${c.id}/comments`, { message }), 'コメントを投稿しました').catch(() => {});
    reload();
  };
}

// ---- 添付 ----
async function tabFiles({ c, me, box }) {
  const { items } = await api.get(`/cases/${c.id}/attachments`);
  const canUpload = ['SALES', 'PRODUCTION', 'ADMIN'].includes(me.role);
  box.innerHTML = html`
    ${canUpload ? h`<form class="card toolbar" id="up"><input type="file" name="file" required style="flex:1">
      <button class="btn primary">アップロード</button></form>` : ''}
    ${table(items, [
      { label: 'ファイル名', get: (a) => h`<a href="${api.fileUrl(`/attachments/${a.id}/file`)}" target="_blank">${a.fileName}</a>` },
      { label: 'サイズ', get: (a) => `${num(Math.ceil(a.sizeBytes / 1024))} KB`, cls: 'num' },
      { label: '登録者', get: (a) => a.uploadedByName ?? '—' },
      { label: '登録日時', get: (a) => dateTime(a.uploadedAt) },
    ], '添付ファイルはありません')}`;
  const f = box.querySelector('#up');
  if (f) {
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      const file = f.file.files[0];
      if (!file) return;
      const fd = new FormData();
      fd.append('file', file, file.name);
      const btn = f.querySelector('button'); btn.disabled = true;
      try { await run(() => api.post(`/cases/${c.id}/attachments`, fd), 'アップロードしました'); reload(); } catch { /* toast 済み */ } finally { btn.disabled = false; }
    };
  }
}

// ---- 案件の操作：編集・複製・失注・取消 ----
async function editCase(c) {
  const preOrder = c.status === 'RECEIVED' || c.status === 'QUOTING';
  const [pts, papers, procs, addrs, users] = await run(() => Promise.all([
    preOrder ? api.get('/product-types') : { items: [] },
    preOrder ? api.get('/items', { category: 'PAPER' }) : { items: [] },
    preOrder ? api.get('/items', { category: 'PROCESSING' }) : { items: [] },
    preOrder ? api.get(`/customers/${c.customerId}/delivery-addresses`) : { items: [] },
    api.get('/users'),
  ]));
  const userOpts = (role, v) => h`<option value="">（未設定）</option>${options(users.items.filter((u) => u.role === role || u.role === 'ADMIN'), v ?? '')}`;
  const procIds = new Set(c.processings.map((p) => p.itemId));
  const content = preOrder ? html`
    <label>件名<input name="title" required maxlength="100" value="${c.title}"></label>
    <div class="row">
      ${sel('商品区分', 'productTypeId', options(pts.items.filter((p) => p.isActive || p.id === c.productTypeId), c.productTypeId))}
      <label>部数<input type="number" name="quantity" min="1" required value="${c.quantity}"></label>
      <label>希望納期<input type="date" name="requestedDueDate" required value="${c.requestedDueDate}"></label>
    </div>
    <div class="row">
      ${sel('用紙', 'paperItemId', h`<option value="">（未設定）</option>${options(papers.items, c.paperItemId ?? '')}`)}
      <label>仕上がりサイズ<input name="finishedSize" maxlength="30" value="${c.finishedSize ?? ''}"></label>
      <label>印刷仕様<input name="printSpec" maxlength="100" value="${c.printSpec ?? ''}"></label>
      <label>ページ数<input type="number" name="pageCount" min="1" value="${c.pageCount ?? ''}"></label>
    </div>
    <label>加工</label><div class="toolbar">${procs.items.map((p) => h`<label style="margin:0"><input type="checkbox" name="proc" value="${p.id}" ${procIds.has(p.id) ? raw('checked') : ''}> ${p.name}</label>`)}</div>
    <label>仕様メモ<textarea name="specNote" maxlength="1000">${c.specNote ?? ''}</textarea></label>
    <div class="row">
      ${sel('納品先', 'deliveryAddressId', h`<option value="">（未設定）</option>${options(addrs.items.filter((a) => a.isActive || a.id === c.deliveryAddressId), c.deliveryAddressId ?? '')}`)}
      <label>顧客側の番号<input name="customerReference" value="${c.customerReference ?? ''}"></label>
    </div>
    <div class="row">${sel('営業担当', 'salesUserId', userOpts('SALES', c.salesUserId))}${sel('制作担当', 'productionUserId', userOpts('PRODUCTION', c.productionUserId))}</div>
    <label>備考<textarea name="note" maxlength="2000">${c.note ?? ''}</textarea></label>`
    : html`<p class="muted">受注後は担当者と備考だけ変更できます。</p>
    <div class="row">${sel('営業担当', 'salesUserId', userOpts('SALES', c.salesUserId))}${sel('制作担当', 'productionUserId', userOpts('PRODUCTION', c.productionUserId))}</div>
    <label>備考<textarea name="note" maxlength="2000">${c.note ?? ''}</textarea></label>`;
  wideModal(modal(`案件 ${c.caseNo} を編集`, content, async (f) => {
    const s = (k) => (f[k].value.trim() === '' ? null : f[k].value.trim());
    const n = (k) => (f[k].value === '' ? null : Number(f[k].value));
    const body = { version: c.version, salesUserId: n('salesUserId'), productionUserId: n('productionUserId'), note: s('note') };
    if (preOrder) {
      Object.assign(body, {
        title: f.title.value.trim(), productTypeId: Number(f.productTypeId.value), quantity: Number(f.quantity.value),
        requestedDueDate: f.requestedDueDate.value, paperItemId: n('paperItemId'), finishedSize: s('finishedSize'),
        printSpec: s('printSpec'), pageCount: n('pageCount'), specNote: s('specNote'), deliveryAddressId: n('deliveryAddressId'),
        customerReference: s('customerReference'),
        processingItemIds: [...f.querySelectorAll('input[name="proc"]:checked')].map((x) => Number(x.value)),
      });
    }
    // 変わった項目だけ送る（履歴に変更項目として残るため）
    const cur = { ...c, processingItemIds: c.processings.map((p) => p.itemId) };
    const same = (k) => (k === 'processingItemIds'
      ? [...body[k]].sort().join() === [...cur[k]].sort().join()
      : (body[k] ?? null) === (cur[k] ?? null));
    for (const k of Object.keys(body)) if (k !== 'version' && same(k)) delete body[k];
    if (Object.keys(body).length === 1) { toast('変更はありません'); return; }
    await run(() => api.patch(`/cases/${c.id}`, body), '案件を更新しました');
    reload();
  }));
}

function copyCase(c) {
  modal(`案件 ${c.caseNo} を複製（リピート）`, html`
    <p class="muted">仕様・顧客・納品先を写した新しい案件を作ります。</p>
    <div class="row">
      <label>受付日<input type="date" name="receivedDate" required value="${today()}"></label>
      ${sel('受付経路', 'source', sourceOptions(c.source))}
    </div>
    <div class="row">
      <label>部数<input type="number" name="quantity" min="1" required value="${c.quantity}"></label>
      <label>希望納期<input type="date" name="requestedDueDate" required value="${addDays(today(), 14)}"></label>
    </div>
    <label><input type="checkbox" name="copyLatestQuoteLines" checked> 最新見積の明細を下書きに写す（単価は今日の単価表で再計算）</label>`,
  async (f) => {
    const body = {
      receivedDate: f.receivedDate.value, source: f.source.value, quantity: Number(f.quantity.value),
      requestedDueDate: f.requestedDueDate.value, copyLatestQuoteLines: f.copyLatestQuoteLines.checked,
    };
    const nc = await run(() => api.post(`/cases/${c.id}/copy`, body), `案件を複製しました`);
    go(`/cases/${nc.id}`);
  }, '複製する');
}

function closeCase(c, kind) {
  const label = kind === 'lose' ? '失注' : '取消';
  modal(`案件を${label}にする`, html`
    <p>${c.caseNo} ${c.title} を「${label}」にします。この操作は元に戻せません。${kind === 'cancel' ? '発行済みの作業指示は取り消され、工程の予約は解放されます。' : ''}</p>
    <label>${label}理由（必須）<textarea name="reason" required maxlength="500"></textarea></label>`,
  async (f) => {
    await run(() => api.post(`/cases/${c.id}/${kind}`, { version: c.version, reason: f.reason.value.trim() }), `${label}にしました`);
    reload();
  }, `${label}にする`);
}

// 通知などの /quotes/:id リンクは案件詳細の見積タブへ
register('/quotes/:id', async ({ params, el }) => {
  const q = await api.get(`/quotes/${params.id}`);
  el.innerHTML = html`<p class="loading">移動しています…</p>`;
  location.replace(`#/cases/${q.caseId}?tab=quotes&quote=${q.id}`);
});

// ================= 承認待ち一覧（SCR-031） =================
const SCOPES = [['PENDING_FOR_ME', '承認待ち'], ['REQUESTED_BY_ME', '自分が依頼'], ['ALL', 'すべて']];
menu('値引き承認', '/approvals', { roles: ['ACCOUNTING', 'ADMIN'], group: '業務', order: 12 });
register('/approvals', async ({ query, el, me }) => {
  const scope = SCOPES.some(([k]) => k === query.get('scope')) ? query.get('scope') : (me.canApproveDiscount === false ? 'REQUESTED_BY_ME' : 'PENDING_FOR_ME');
  const page = Math.max(1, Number(query.get('page')) || 1);
  const r = await api.get('/approvals', { scope, page, pageSize: 50 });
  const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
  const qs = (s, p) => `/approvals?scope=${s}&page=${p}`;
  el.innerHTML = html`<h2>値引き承認</h2>
    ${me.canApproveDiscount === false ? h`<p class="notice">あなたには値引きの承認権限がありません。自分が依頼した分を表示します。</p>` : ''}
    <nav class="tabs">${SCOPES.map(([k, l]) => h`<a href="#${qs(k, 1)}" class="${k === scope ? 'on' : ''}">${l}</a>`)}</nav>
    ${table(r.items, [
      { label: '依頼日時', get: (x) => dateTime(x.requestedAt) },
      { label: '案件', get: (x) => lnk(`/cases/${x.caseId}?tab=quotes&quote=${x.quoteId}`, x.caseNo) },
      { label: '見積', get: (x) => x.quoteDisplayNo },
      { label: '顧客', get: (x) => x.customerName },
      { label: '小計', get: (x) => yen(x.subtotal), cls: 'num' },
      { label: '値引額', get: (x) => yen(x.discountAmount), cls: 'num' },
      { label: '値引率', get: (x) => `${x.discountRate}%`, cls: 'num' },
      { label: '税込合計', get: (x) => yen(x.totalAmount), cls: 'num' },
      { label: '値引理由', get: (x) => x.discountReason ?? '' },
      { label: '依頼者', get: (x) => x.requestedByName },
      { label: '結果', get: (x) => (x.decision ? APPROVAL_STATUS[x.decision] ?? x.decision : '未決') },
      { label: '', get: (x) => (scope === 'PENDING_FOR_ME' && !x.decision
        ? h`<button class="btn small primary" data-ap="${x.quoteId}">承認</button> <button class="btn small danger" data-rj="${x.quoteId}">差戻し</button>` : '') },
    ], scope === 'PENDING_FOR_ME' ? '承認待ちの見積はありません' : 'データがありません')}
    ${pages > 1 ? h`<div class="toolbar" style="margin-top:8px">
      ${page > 1 ? h`<a class="btn small" href="#${qs(scope, page - 1)}">前へ</a>` : ''}
      <span class="muted">${page} / ${pages}（${r.total}件）</span>
      ${page < pages ? h`<a class="btn small" href="#${qs(scope, page + 1)}">次へ</a>` : ''}</div>` : ''}`;
  el.querySelectorAll('[data-ap]').forEach((b) => { b.onclick = () => approveDialog(b.dataset.ap, 'approve', reload).catch(() => {}); });
  el.querySelectorAll('[data-rj]').forEach((b) => { b.onclick = () => approveDialog(b.dataset.rj, 'reject', reload).catch(() => {}); });
});
