// 製造：納期確認・工程表・受注（入稿確認／作業指示／分納合意）・作業指示（実績入力／不足時の判断）
import { register, menu, go, reload } from '../app.js';
import { api } from '../api.js';
import {
  html, h, raw, table, modal, run, toast, formData, options, badge, num, date, dateTime, today, addDays,
} from '../ui.js';

const G = '製造';
menu('納期確認', '/due-dates', { roles: ['PRODUCTION'], group: G, order: 300 });
menu('工程表', '/schedule', { roles: ['PRODUCTION', 'SALES'], group: G, order: 310 });
menu('受注一覧', '/orders', { roles: ['PRODUCTION', 'SALES', 'SHIPPING'], group: G, order: 320 });
menu('作業指示', '/work-orders', { roles: ['PRODUCTION'], group: G, order: 330 });

// ---------- 表示用の辞書・小物 ----------
const INQ_STATUS = { OPEN: '回答待ち', ANSWERED: '回答済', CANCELLED: '取消' };
const INQ_ANSWER = { AVAILABLE: '希望どおり可', ALTERNATIVE: '別日を提案' };
const RES_STATUS = { TENTATIVE: '仮押さえ', CONFIRMED: '確定', IN_PROGRESS: '作業中', DONE: '完了', RELEASED: '解放' };
const PROCESS = { PREPRESS: '製版', PRINT: '印刷', PROCESSING: '加工', OUTSOURCE: '外注' };
const PURPOSE = { NORMAL: '通常', REPRINT: '刷り直し', REMAINDER: '残数' };
const WO_STATUS = { ISSUED: '発行済', IN_PROGRESS: '製造中', COMPLETED: '完了', CANCELLED: '取消' };
const WO_KIND = { NORMAL: '通常', REPRINT: '刷り直し', REMAINDER: '残数' };
const PF_RESULT = { OK: 'OK', NG: 'NG', NA: '対象外' };
const SHORTAGE = { REPRINT: '刷り直し', SPLIT: '分納で調整' };

const canProd = (me) => ['PRODUCTION', 'ADMIN'].includes(me.role);
const canSales = (me) => ['SALES', 'ADMIN'].includes(me.role);
const entries = (o) => Object.entries(o).map(([id, name]) => ({ id, name }));

/** JST の 'YYYY-MM-DD' と 'HH:MM' */
const jstDate = (iso) => new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString().slice(0, 10);
const jstTime = (iso) => new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString().slice(11, 16);
/** 日付と時刻（JST）から ISO 8601（+09:00） */
const toIso = (d, t) => `${d}T${t}:00+09:00`;
const span = (r) => `${jstDate(r.plannedStart)} ${jstTime(r.plannedStart)}〜${jstTime(r.plannedEnd)}`;

let equipCache = null;
async function equipments() {
  if (!equipCache) equipCache = (await api.get('/equipments')).items.filter((e) => e.isActive);
  return equipCache;
}
async function productionUsers() {
  return (await api.get('/users', { role: 'PRODUCTION' })).items;
}

/** 工程予約の入力欄（設備・日付・開始・終了） prefix で name を分ける */
function slotFields(eqs, prefix = '', d = today()) {
  return h`<div class="row">
    <label>設備<select name="${prefix}equipmentId"><option value="">（なし）</option>${options(eqs, '', (e) => e.id, (e) => `${e.name}（${PROCESS[e.processType] ?? e.processType}）`)}</select></label>
    <label>日付<input type="date" name="${prefix}date" value="${d}"></label>
    <label>開始<input type="time" name="${prefix}start" value="09:00"></label>
    <label>終了<input type="time" name="${prefix}end" value="12:00"></label>
  </div>`;
}
/** slotFields の値を API の Slot に（設備が空なら null） */
function readSlot(form, eqs, prefix = '') {
  const v = (n) => form.elements[prefix + n]?.value;
  const eqId = Number(v('equipmentId'));
  if (!eqId) return null;
  const eq = eqs.find((e) => e.id === eqId);
  return {
    equipmentId: eqId,
    processType: eq.processType,
    plannedStart: toIso(v('date'), v('start')),
    plannedEnd: toIso(v('date'), v('end')),
  };
}

/** 空き枠を調べる小さな部品。container 内の [data-avail] ボタンで動く */
function availabilityBox(eqs, from) {
  return h`<fieldset class="card"><legend>空き確認</legend><div class="row">
    <label>設備<select data-av-eq>${options(eqs, '', (e) => e.id, (e) => e.name)}</select></label>
    <label>開始日<input type="date" data-av-from value="${from}"></label>
    <label>終了日<input type="date" data-av-to value="${addDays(from, 6)}"></label>
    <label>所要（分）<input type="number" data-av-min value="120" min="15" step="15"></label>
    <button type="button" class="btn small" data-avail>空きを見る</button></div>
    <div data-av-out class="muted"></div></fieldset>`;
}
function bindAvailability(root) {
  const btn = root.querySelector('[data-avail]');
  if (!btn) return;
  btn.onclick = () => run(async () => {
    const r = await api.get('/schedule/availability', {
      equipmentId: root.querySelector('[data-av-eq]').value,
      from: root.querySelector('[data-av-from]').value,
      to: root.querySelector('[data-av-to]').value,
      durationMinutes: root.querySelector('[data-av-min]').value,
    });
    const out = root.querySelector('[data-av-out]');
    out.innerHTML = r.freeSlots.length
      ? html`<b>${r.equipmentName}</b> の空き：<ul>${r.freeSlots.map((s) => h`<li>${jstDate(s.start)} ${jstTime(s.start)}〜${jstDate(s.end) === jstDate(s.start) ? '' : jstDate(s.end) + ' '}${jstTime(s.end)}</li>`)}</ul>`
      : html`<b>${r.equipmentName}</b>：この期間に空きはありません`;
  });
}

function pager(el, res, query, base) {
  const pages = Math.max(1, Math.ceil(res.total / res.pageSize));
  if (pages <= 1) return '';
  const q = (p) => { const u = new URLSearchParams(query); u.set('page', p); return `#${base}?${u}`; };
  return h`<div class="toolbar">${res.page > 1 ? h`<a class="btn small" href="${q(res.page - 1)}">前へ</a>` : ''}
    <span class="muted">${res.page} / ${pages}（${res.total}件）</span>
    ${res.page < pages ? h`<a class="btn small" href="${q(res.page + 1)}">次へ</a>` : ''}</div>`;
}

// ================= 納期確認一覧・回答（SCR-023） =================
register('/due-dates', async ({ el, query, me }) => {
  const status = query.get('status') ?? 'OPEN';
  const page = query.get('page') || 1;
  const [res, eqs] = await Promise.all([api.get('/due-date-inquiries', { status, page, pageSize: 50 }), equipments()]);
  el.innerHTML = html`<h2>納期確認</h2>
  <div class="toolbar"><label>状態<select id="st"><option value="">すべて</option>${options(entries(INQ_STATUS), status)}</select></label></div>
  ${table(res.items, [
    { label: '案件', get: (r) => h`<a href="#/cases/${r.caseId}">${r.caseNo}</a><br>${r.caseTitle}` },
    { label: '顧客', get: (r) => r.customerName },
    { label: '部数', cls: 'num', get: (r) => num(r.quantity) },
    { label: '希望納期', get: (r) => date(r.requestedDueDate) },
    { label: '依頼', get: (r) => h`${r.requestedByName}<br><span class="muted">${r.message ?? ''}</span>` },
    { label: '状態', get: (r) => badge(r.status, INQ_STATUS) },
    { label: '回答', get: (r) => (r.answer ? h`${INQ_ANSWER[r.answer]}：${date(r.answeredDueDate)}<br><span class="muted">${r.answerMessage ?? ''} ${r.answeredByName ?? ''}</span>` : '—') },
    { label: '', get: (r) => (r.status === 'OPEN' && canProd(me) ? h`<button class="btn small primary" data-answer="${r.id}">回答</button>` : '') },
  ], '該当する納期確認はありません')}
  ${pager(el, res, query, '/due-dates')}
  ${availabilityBox(eqs, today())}`;
  el.querySelector('#st').onchange = (e) => go(`/due-dates?status=${e.target.value}`);
  bindAvailability(el);
  el.querySelectorAll('[data-answer]').forEach((b) => {
    b.onclick = () => {
      const inq = res.items.find((x) => x.id === Number(b.dataset.answer));
      const w = modal(`納期回答：${inq.caseNo} ${inq.caseTitle}`, html`
        <p>希望納期 <b>${date(inq.requestedDueDate)}</b>・${num(inq.quantity)}部</p>
        <div class="row"><label>回答<select name="answer">${options(entries(INQ_ANSWER), 'AVAILABLE')}</select></label>
        <label>回答納期<input type="date" name="answeredDueDate" required value="${inq.requestedDueDate}"></label></div>
        <label>メッセージ<textarea name="answerMessage" rows="2"></textarea></label>
        <p><b>工程の仮押さえ</b>（1件以上必須。受注前は仮押さえ、見積の有効期限まで保持）</p>
        ${slotFields(eqs, 's0_')}${slotFields(eqs, 's1_')}${slotFields(eqs, 's2_')}
        ${availabilityBox(eqs, today())}`, async (form) => {
        const d = formData(form);
        const reservations = ['s0_', 's1_', 's2_'].map((p) => readSlot(form, eqs, p)).filter(Boolean);
        await run(() => api.post(`/due-date-inquiries/${inq.id}/answer`, {
          answer: d.answer, answeredDueDate: d.answeredDueDate, answerMessage: d.answerMessage, reservations,
        }), '回答しました');
        reload();
      }, '回答する');
      w.querySelector('[name="s0_equipmentId"]').value = String(eqs.find((e) => e.processType === 'PRINT')?.id ?? eqs[0]?.id ?? '');
      bindAvailability(w);
    };
  });
});

// ================= 工程表（SCR-060） =================
register('/schedule', async ({ el, query, me }) => {
  const from = query.get('from') || today();
  const days = Number(query.get('days') || 7);
  const to = addDays(from, days - 1);
  const [res, eqs] = await Promise.all([
    api.get('/schedule/reservations', { from, to: addDays(to, 1), includeReleased: query.get('rel') === '1' ? 'true' : 'false' }),
    equipments(),
  ]);
  const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
  const cell = (eq, d) => res.items.filter((r) => r.equipmentId === eq.id && jstDate(r.plannedStart) === d);
  el.innerHTML = html`<h2>工程表</h2>
  <div class="toolbar">
    <a class="btn small" href="#/schedule?from=${addDays(from, -7)}">← 前週</a>
    <input type="date" id="from" value="${from}">
    <a class="btn small" href="#/schedule?from=${addDays(from, 7)}">翌週 →</a>
    <label><input type="checkbox" id="rel" ${query.get('rel') === '1' ? raw('checked') : ''}> 解放済みも表示</label>
    ${canProd(me) ? h`<button class="btn primary small" id="add">予約を追加</button>` : ''}
  </div>
  <table class="tbl"><thead><tr><th>設備</th>${dates.map((d) => h`<th>${d.slice(5)}</th>`)}</tr></thead>
  <tbody>${eqs.map((eq) => h`<tr><th>${eq.name}</th>${dates.map((d) => h`<td>${cell(eq, d).map((r) =>
    h`<div class="badge st-${r.status}" title="${r.caseTitle}">${jstTime(r.plannedStart)}-${jstTime(r.plannedEnd)} <a href="#/cases/${r.caseId}">${r.caseNo}</a> ${RES_STATUS[r.status] ?? r.status}</div>`)}</td>`)}</tr>`)}</tbody></table>
  <h3>予約一覧</h3>
  ${table(res.items, [
    { label: '日時', get: (r) => span(r) },
    { label: '設備', get: (r) => h`${r.equipmentName}<br><span class="muted">${PROCESS[r.processType] ?? r.processType}</span>` },
    { label: '案件', get: (r) => h`<a href="#/cases/${r.caseId}">${r.caseNo}</a> ${r.caseTitle}` },
    { label: '用途', get: (r) => PURPOSE[r.purpose] ?? r.purpose },
    { label: '作業指示', get: (r) => (r.workOrderId ? h`<a href="#/work-orders/${r.workOrderId}">#${r.workOrderId}</a>` : '—') },
    { label: '状態', get: (r) => h`${badge(r.status, RES_STATUS)}${r.holdExpiresOn ? h`<br><span class="muted">期限 ${r.holdExpiresOn}</span>` : ''}` },
    { label: '担当', get: (r) => r.assigneeUserName ?? '—' },
    { label: '', get: (r) => (canProd(me) && !['RELEASED', 'DONE'].includes(r.status)
      ? h`<button class="btn small" data-edit="${r.id}">変更</button> <button class="btn small danger" data-rel="${r.id}">解放</button>` : '') },
  ], 'この期間の予約はありません')}`;
  const nav = (f, rel) => go(`/schedule?from=${f}${rel ? '&rel=1' : ''}`);
  el.querySelector('#from').onchange = (e) => nav(e.target.value, el.querySelector('#rel').checked);
  el.querySelector('#rel').onchange = (e) => nav(from, e.target.checked);
  const find = (id) => res.items.find((x) => x.id === Number(id));
  el.querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => editReservation(find(b.dataset.edit), eqs); });
  el.querySelectorAll('[data-rel]').forEach((b) => { b.onclick = () => releaseReservation(find(b.dataset.rel)); });
  el.querySelector('#add')?.addEventListener('click', () => addReservation(eqs, from));
});

async function editReservation(r, eqs) {
  const users = await productionUsers();
  modal(`予約の変更：${r.caseNo} ${r.equipmentName}`, html`
    <label>設備<select name="equipmentId">${options(eqs.filter((e) => e.processType === r.processType), r.equipmentId)}</select></label>
    <div class="row"><label>日付<input type="date" name="date" value="${jstDate(r.plannedStart)}" required></label>
    <label>開始<input type="time" name="start" value="${jstTime(r.plannedStart)}" required></label>
    <label>終了<input type="time" name="end" value="${jstTime(r.plannedEnd)}" required></label></div>
    <label>担当<select name="assigneeUserId"><option value="">（未定）</option>${options(users, r.assigneeUserId)}</select></label>
    <label>備考<input name="note" value="${r.note ?? ''}"></label>`, async (form) => {
    const d = formData(form);
    await run(() => api.patch(`/schedule/reservations/${r.id}`, {
      version: r.version,
      equipmentId: Number(d.equipmentId),
      plannedStart: toIso(d.date, d.start),
      plannedEnd: toIso(d.date, d.end),
      assigneeUserId: d.assigneeUserId ? Number(d.assigneeUserId) : null,
      note: d.note ?? null,
    }), '予約を変更しました');
    reload();
  });
}

function releaseReservation(r) {
  modal(`予約の解放：${r.caseNo} ${span(r)}`, html`<label>理由<input name="reason" required maxlength="500"></label>`, async (form) => {
    await run(() => api.post(`/schedule/reservations/${r.id}/release`, { version: r.version, reason: formData(form).reason }), '予約を解放しました');
    reload();
  }, '解放する');
}

function addReservation(eqs, d, caseId = '') {
  const w = modal('工程予約の追加', html`
    <div class="row"><label>案件ID<input type="number" name="caseId" required value="${caseId}"></label>
    <label>用途<select name="purpose">${options(entries(PURPOSE), 'NORMAL')}</select></label></div>
    ${slotFields(eqs, '', d)}
    <label>備考<input name="note"></label>
    ${availabilityBox(eqs, d)}`, async (form) => {
    const slot = readSlot(form, eqs);
    if (!slot) { const e = new Error('設備を選んでください'); toast(e.message, 'error'); throw e; }
    const d2 = formData(form);
    await run(() => api.post('/schedule/reservations', { ...slot, caseId: Number(d2.caseId), purpose: d2.purpose, note: d2.note }), '予約を追加しました');
    reload();
  }, '追加');
  bindAvailability(w);
}

// ================= 受注一覧 =================
register('/orders', async ({ el, query }) => {
  const q = query.get('q') || '';
  const hasRemaining = query.get('hasRemaining') || '';
  const page = query.get('page') || 1;
  const res = await api.get('/orders', { q, hasRemaining, page, pageSize: 50 });
  el.innerHTML = html`<h2>受注一覧</h2>
  <form class="toolbar" id="f"><input name="q" placeholder="受注番号・案件名・顧客" value="${q}">
    <select name="hasRemaining"><option value="">すべて</option>
    <option value="true" ${hasRemaining === 'true' ? raw('selected') : ''}>未出荷あり</option>
    <option value="false" ${hasRemaining === 'false' ? raw('selected') : ''}>出荷完了</option></select>
    <button class="btn small">検索</button></form>
  ${table(res.items, [
    { label: '受注番号', get: (o) => h`<a href="#/orders/${o.id}">${o.orderNo}</a>` },
    { label: '案件', get: (o) => h`<a href="#/cases/${o.caseId}">${o.caseNo}</a> ${o.caseTitle}` },
    { label: '顧客', get: (o) => o.customerName },
    { label: '受注日', get: (o) => date(o.orderDate) },
    { label: '確定納期', get: (o) => date(o.confirmedDueDate) },
    { label: '部数', cls: 'num', get: (o) => num(o.quantity) },
    { label: '出荷済', cls: 'num', get: (o) => num(o.shippedQuantity) },
    { label: '残数', cls: 'num', get: (o) => num(o.remainingQuantity) },
  ], '受注はありません')}
  ${pager(el, res, query, '/orders')}`;
  el.querySelector('#f').onsubmit = (ev) => {
    ev.preventDefault();
    const d = formData(ev.target);
    go(`/orders?${new URLSearchParams(Object.entries(d).filter(([, v]) => v !== undefined))}`);
  };
});

// ================= 受注詳細（入稿確認・作業指示・進捗・分納合意） =================
register('/orders/:id', async ({ el, params, me }) => {
  const id = params.id;
  const o = await api.get(`/orders/${id}`);
  const [progress, pf, wos, ships, checklist] = await Promise.all([
    api.get(`/orders/${id}/progress`),
    api.get(`/orders/${id}/preflight-checks`),
    api.get('/work-orders', { orderId: id, pageSize: 100 }),
    api.get('/shipments', { orderId: id, pageSize: 100 }),
    api.get('/checklist-items'),
  ]);
  const latestPf = pf.items.reduce((a, b) => (!a || b.attemptNo > a.attemptNo ? b : a), null);
  const items = checklist.items.filter((c) => c.isActive);
  el.innerHTML = html`<h2>受注 ${o.orderNo}</h2>
  <p><a href="#/cases/${o.caseId}">案件 ${o.caseNo} ${o.caseTitle} へ</a> ／ <a href="#/orders">受注一覧へ</a></p>
  <div class="grid">
  <div class="card"><h3>受注内容</h3><dl class="props">
    <dt>顧客</dt><dd>${o.customerName}</dd>
    <dt>見積</dt><dd>${o.quoteDisplayNo}</dd>
    <dt>受注日</dt><dd>${date(o.orderDate)}</dd>
    <dt>確定納期</dt><dd>${date(o.confirmedDueDate)}</dd>
    <dt>部数</dt><dd>${num(o.quantity)}</dd>
    <dt>納品先</dt><dd>${o.deliveryAddressName}</dd>
    <dt>入稿データ</dt><dd>${o.dataFileName ?? '—'}</dd>
    <dt>顧客発注番号</dt><dd>${o.customerPoNo ?? '—'}</dd>
    <dt>備考</dt><dd>${o.note ?? '—'}</dd></dl></div>
  <div class="card"><h3>進捗</h3><dl class="props">
    <dt>受注数</dt><dd>${num(progress.orderedQuantity)}</dd>
    <dt>良品累計</dt><dd>${num(progress.goodQuantityTotal)}</dd>
    <dt>不良累計</dt><dd>${num(progress.defectQuantityTotal)}</dd>
    <dt>出荷累計</dt><dd>${num(progress.shippedQuantityTotal)}</dd>
    <dt>残数</dt><dd>${num(progress.remainingQuantity)}</dd>
    <dt>出荷可能数</dt><dd>${num(progress.shippableQuantity)}</dd>
    <dt>次回出荷予定</dt><dd>${date(progress.nextScheduledDate)}</dd></dl>
    ${['SHIPPING', 'ADMIN'].includes(me.role) && progress.remainingQuantity > 0 ? h`<a class="btn small primary" href="#/shipments?new=${o.id}">出荷を登録</a>` : ''}
  </div></div>

  <div class="card"><h3>入稿データ確認 ${latestPf ? badge(latestPf.result, PF_RESULT) : h`<span class="muted">未実施</span>`}</h3>
  ${table(pf.items, [
    { label: '回', get: (p) => p.attemptNo },
    { label: 'ファイル', get: (p) => p.dataFileName },
    { label: '結果', get: (p) => badge(p.result, PF_RESULT) },
    { label: 'NG 項目', get: (p) => p.results.filter((r) => r.result === 'NG').map((r) => `${r.checklistItemName}${r.comment ? `（${r.comment}）` : ''}`).join('、') || '—' },
    { label: '確認者', get: (p) => h`${p.checkedByName}<br><span class="muted">${dateTime(p.checkedAt)}</span>` },
    { label: '備考', get: (p) => p.note ?? '' },
  ], 'まだ確認していません')}
  ${canProd(me) ? h`<form id="pf" class="card"><h4>確認を記録</h4>
    <label>確認したファイル<input name="dataFileName" required value="${o.dataFileName ?? ''}"></label>
    <table class="tbl"><thead><tr><th>項目</th><th>結果</th><th>コメント</th></tr></thead><tbody>
    ${items.map((c) => h`<tr><td>${c.name}<br><span class="muted">${c.description ?? ''}</span></td>
      <td><select name="r_${c.id}">${options(entries(PF_RESULT), 'OK')}</select></td>
      <td><input name="c_${c.id}"></td></tr>`)}</tbody></table>
    <label>備考（NG のときは再入稿の依頼内容を必ず）<textarea name="note" rows="2"></textarea></label>
    <button class="btn primary">記録する</button></form>` : ''}
  </div>

  <div class="card"><h3>作業指示</h3>
  ${table(wos.items, [
    { label: '番号', get: (w) => h`<a href="#/work-orders/${w.id}">${w.workOrderNo}</a>` },
    { label: '種別', get: (w) => WO_KIND[w.kind] ?? w.kind },
    { label: '状態', get: (w) => badge(w.status, WO_STATUS) },
    { label: '発行日', get: (w) => date(w.issueDate) },
    { label: '指示数', cls: 'num', get: (w) => num(w.instructedQuantity) },
    { label: '良品', cls: 'num', get: (w) => num(w.goodQuantityTotal) },
    { label: '引渡予定', get: (w) => date(w.handoverDate) },
    { label: '担当', get: (w) => w.productionUserName ?? '—' },
  ], '作業指示はまだありません')}
  ${canProd(me) ? h`<button class="btn primary" id="newWo" ${latestPf?.result === 'OK' || wos.items.length ? '' : raw('title="入稿データ確認が OK になってから発行できます"')}>作業指示を作成</button>` : ''}
  </div>

  <div class="card"><h3>出荷</h3>
  ${table(ships.items, [
    { label: '番号', get: (s) => h`<a href="#/shipments/${s.id}">${s.shipmentNo}</a>` },
    { label: '回', get: (s) => `第${s.splitNo}回` },
    { label: '状態', get: (s) => badge(s.status, { PLANNED: '出荷予定', SHIPPED: '出荷済', CANCELLED: '取消' }) },
    { label: '出荷日', get: (s) => date(s.shipmentDate) },
    { label: '数量', cls: 'num', get: (s) => num(s.quantity) },
    { label: '残数', cls: 'num', get: (s) => num(s.remainingAfter) },
  ], '出荷はまだありません')}
  ${canSales(me) && progress.remainingQuantity > 1 ? h`<button class="btn" id="split">分納を合意</button>` : ''}
  </div>`;

  el.querySelector('#pf')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const d = formData(f);
    const results = items.map((c) => ({ checklistItemId: c.id, result: d[`r_${c.id}`], comment: d[`c_${c.id}`] ?? null }));
    await run(() => api.post(`/orders/${id}/preflight-checks`, { dataFileName: d.dataFileName, results, note: d.note ?? null }), '入稿データ確認を記録しました');
    reload();
  });
  el.querySelector('#newWo')?.addEventListener('click', () => newWorkOrder(o, progress, wos.items));
  el.querySelector('#split')?.addEventListener('click', () => {
    modal('分納の合意', html`<p>残数 ${num(progress.remainingQuantity)} 部</p>
      <label>先に届ける部数<input type="number" name="firstQuantity" min="1" max="${progress.remainingQuantity - 1}" required></label>
      <label>残りの納期<input type="date" name="remainingDueDate" required value="${o.confirmedDueDate}"></label>
      <label>備考<textarea name="note" rows="2"></textarea></label>`, async (form) => {
      await run(() => api.post(`/orders/${id}/split-agreements`, formData(form)), '分納を合意しました');
      reload();
    }, '合意を記録');
  });
});

async function newWorkOrder(o, progress, existing) {
  const [users, resv] = await Promise.all([
    productionUsers(),
    api.get('/schedule/reservations', { caseId: o.caseId, from: addDays(o.orderDate, -90), to: addDays(o.confirmedDueDate, 180) }),
  ]);
  const free = resv.items.filter((r) => !r.workOrderId && !['RELEASED', 'DONE'].includes(r.status));
  const hasNormal = existing.some((w) => w.kind === 'NORMAL' && w.status !== 'CANCELLED');
  const pending = existing.filter((w) => ['ISSUED', 'IN_PROGRESS'].includes(w.status))
    .reduce((s, w) => s + Math.max(0, w.instructedQuantity - w.goodQuantityTotal), 0);
  const defQty = Math.max(1, progress.remainingQuantity - Math.max(0, progress.goodQuantityTotal - progress.shippedQuantityTotal) - pending);
  modal(`作業指示の作成：${o.orderNo}`, html`
    <div class="row"><label>種別<select name="kind">${options(entries(WO_KIND), hasNormal ? 'REMAINDER' : 'NORMAL')}</select></label>
    <label>発行日<input type="date" name="issueDate" required value="${today()}"></label>
    <label>指示数<input type="number" name="instructedQuantity" required min="1" value="${hasNormal ? defQty : o.quantity}"></label></div>
    <div class="row"><label>製造担当<select name="productionUserId"><option value="">（未定）</option>${options(users, '')}</select></label>
    <label>引渡予定日<input type="date" name="handoverDate" value="${addDays(o.confirmedDueDate, -1)}"></label></div>
    <label>加工指示<textarea name="processingInstruction" rows="2"></textarea></label>
    <label>分納の指示<input name="splitInstruction"></label>
    <label>備考<textarea name="note" rows="2"></textarea></label>
    <p><b>結びつける工程予約</b></p>
    ${free.length ? free.map((r) => h`<label><input type="checkbox" name="res_${r.id}" checked> ${span(r)} ${r.equipmentName}（${RES_STATUS[r.status]}）</label>`)
    : h`<p class="muted">この案件の未使用の工程予約はありません（工程表で追加できます）</p>`}`, async (form) => {
    const d = formData(form);
    const body = {
      kind: d.kind,
      issueDate: d.issueDate,
      instructedQuantity: d.instructedQuantity,
      productionUserId: d.productionUserId ? Number(d.productionUserId) : null,
      handoverDate: d.handoverDate ?? null,
      processingInstruction: d.processingInstruction ?? null,
      splitInstruction: d.splitInstruction ?? null,
      note: d.note ?? null,
      reservationIds: free.filter((r) => d[`res_${r.id}`]).map((r) => r.id),
    };
    const w = await run(() => api.post(`/orders/${o.id}/work-orders`, body), '作業指示を作成しました');
    go(`/work-orders/${w.id}`);
  }, '作成');
}

// ================= 作業指示一覧（SCR-051/061） =================
register('/work-orders', async ({ el, query }) => {
  const status = query.get('status') ?? '';
  const page = query.get('page') || 1;
  const res = await api.get('/work-orders', { status, page, pageSize: 50 });
  el.innerHTML = html`<h2>作業指示</h2>
  <div class="toolbar"><label>状態<select id="st"><option value="">すべて</option>${options(entries(WO_STATUS), status)}</select></label>
  <a class="btn small" href="#/orders">受注一覧から作成</a></div>
  ${table(res.items, [
    { label: '番号', get: (w) => h`<a href="#/work-orders/${w.id}">${w.workOrderNo}</a>` },
    { label: '受注', get: (w) => h`<a href="#/orders/${w.orderId}">${w.orderNo}</a>` },
    { label: '案件', get: (w) => h`<a href="#/cases/${w.caseId}">${w.caseTitle}</a><br><span class="muted">${w.customerName}</span>` },
    { label: '種別', get: (w) => WO_KIND[w.kind] ?? w.kind },
    { label: '状態', get: (w) => badge(w.status, WO_STATUS) },
    { label: '指示数', cls: 'num', get: (w) => num(w.instructedQuantity) },
    { label: '良品', cls: 'num', get: (w) => num(w.goodQuantityTotal) },
    { label: '引渡予定', get: (w) => date(w.handoverDate) },
    { label: '確定納期', get: (w) => date(w.confirmedDueDate) },
    { label: '担当', get: (w) => w.productionUserName ?? '—' },
  ], '作業指示はありません')}
  ${pager(el, res, query, '/work-orders')}`;
  el.querySelector('#st').onchange = (e) => go(`/work-orders?status=${e.target.value}`);
});

// ================= 作業指示詳細（実績入力・不足時の判断・PDF） =================
register('/work-orders/:id', async ({ el, params, me }) => {
  const id = params.id;
  const [w, results, eqs] = await Promise.all([api.get(`/work-orders/${id}`), api.get(`/work-orders/${id}/results`), equipments()]);
  const shortage = w.instructedQuantity - w.goodQuantityTotal;
  const open = ['ISSUED', 'IN_PROGRESS'].includes(w.status);
  const usable = (w.reservations || []).filter((r) => ['CONFIRMED', 'IN_PROGRESS'].includes(r.status));
  const needDecision = canProd(me) && w.status === 'IN_PROGRESS' && results.items.length > 0 && shortage > 0 && !w.shortageAction;
  el.innerHTML = html`<h2>作業指示 ${w.workOrderNo} ${badge(w.status, WO_STATUS)}</h2>
  <p><a href="#/orders/${w.orderId}">受注 ${w.orderNo}</a> ／ <a href="#/cases/${w.caseId}">案件 ${w.caseTitle}</a> ／ <a href="#/work-orders">一覧へ</a></p>
  <div class="actions">
    <a class="btn" href="${api.fileUrl(`/work-orders/${w.id}/pdf`)}" target="_blank">作業指示書 PDF</a>
    ${canProd(me) && w.status !== 'CANCELLED' ? h`<button class="btn" id="edit">指示内容を変更</button>` : ''}
  </div>
  <div class="grid">
  <div class="card"><h3>指示内容</h3><dl class="props">
    <dt>顧客</dt><dd>${w.customerName}</dd>
    <dt>種別</dt><dd>${WO_KIND[w.kind] ?? w.kind}</dd>
    <dt>発行日</dt><dd>${date(w.issueDate)}</dd>
    <dt>指示数</dt><dd>${num(w.instructedQuantity)}</dd>
    <dt>用紙</dt><dd>${w.paperName ?? '—'}</dd>
    <dt>仕上がり</dt><dd>${w.finishedSize ?? '—'}</dd>
    <dt>印刷</dt><dd>${w.printSpec ?? '—'}</dd>
    <dt>加工</dt><dd>${(w.processings || []).map((p) => p.name ?? p).join('、') || '—'}</dd>
    <dt>加工指示</dt><dd>${w.processingInstruction ?? '—'}</dd>
    <dt>入稿データ</dt><dd>${w.dataFileName ?? '—'}</dd>
    <dt>引渡予定</dt><dd>${date(w.handoverDate)}</dd>
    <dt>確定納期</dt><dd>${date(w.confirmedDueDate)}</dd>
    <dt>納品先</dt><dd>${w.deliveryAddressName ?? '—'}</dd>
    <dt>製造担当</dt><dd>${w.productionUserName ?? '—'}</dd>
    <dt>営業担当</dt><dd>${w.salesUserName ?? '—'}</dd>
    <dt>分納の指示</dt><dd>${w.splitInstruction ?? '—'}</dd>
    <dt>備考</dt><dd>${w.note ?? '—'}</dd></dl></div>
  <div class="card"><h3>実績</h3>
    <div class="kpi"><div>良品 <b>${num(w.goodQuantityTotal)}</b></div><div>不良 <b>${num(w.defectQuantityTotal)}</b></div>
    <div>不足 <b>${num(Math.max(0, shortage))}</b></div></div>
    ${w.shortageAction ? h`<p class="notice">不足時の対応：${SHORTAGE[w.shortageAction] ?? w.shortageAction}</p>` : ''}
    ${table(results.items, [
      { label: '記録日時', get: (r) => dateTime(r.recordedAt) },
      { label: '良品', cls: 'num', get: (r) => num(r.goodQuantity) },
      { label: '不良', cls: 'num', get: (r) => num(r.defectQuantity) },
      { label: '記録者', get: (r) => r.recordedByName },
      { label: '備考', get: (r) => r.note ?? '' },
    ], '実績はまだありません')}
    ${canProd(me) && open ? h`<form id="res" class="card"><h4>実績を入力</h4>
      <div class="row"><label>良品数<input type="number" name="goodQuantity" min="0" required value="${Math.max(0, shortage)}"></label>
      <label>不良数<input type="number" name="defectQuantity" min="0" required value="0"></label></div>
      ${usable.length ? h`<label>工程予約<select name="reservationId"><option value="">（指定しない）</option>${options(usable, '', (r) => r.id, (r) => `${span(r)} ${r.equipmentName}`)}</select></label>
      <label><input type="checkbox" name="finishReservation"> この工程を完了にする</label>` : ''}
      <label>備考<input name="note"></label>
      <button class="btn primary">記録する</button></form>` : ''}
    ${needDecision ? h`<form id="sd" class="card notice"><h4>不足 ${num(shortage)} 部の対応</h4>
      <label>対応<select name="action">${options(entries(SHORTAGE), 'REPRINT')}</select></label>
      <label>刷り直し部数<input type="number" name="reprintQuantity" min="1" value="${shortage}"></label>
      <p class="muted">刷り直しの工程予約（任意）</p>${slotFields(eqs, 'sd_')}
      <label>備考<textarea name="note" rows="2"></textarea></label>
      <button class="btn primary">決定する</button></form>` : ''}
  </div></div>
  <div class="card"><h3>工程予約</h3>
  ${table(w.reservations || [], [
    { label: '日時', get: (r) => span(r) },
    { label: '設備', get: (r) => r.equipmentName },
    { label: '工程', get: (r) => PROCESS[r.processType] ?? r.processType },
    { label: '状態', get: (r) => badge(r.status, RES_STATUS) },
    { label: '実績', get: (r) => (r.actualStart ? `${dateTime(r.actualStart)}〜${r.actualEnd ? dateTime(r.actualEnd) : ''}` : '—') },
  ], '結びついた工程予約はありません')}
  <a class="btn small" href="#/schedule">工程表へ</a></div>`;

  el.querySelector('#res')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const d = formData(ev.target);
    const r = await run(() => api.post(`/work-orders/${id}/results`, {
      goodQuantity: d.goodQuantity, defectQuantity: d.defectQuantity,
      reservationId: d.reservationId ? Number(d.reservationId) : null,
      finishReservation: !!d.finishReservation, note: d.note ?? null,
    }), '実績を記録しました');
    if (r.shortage > 0) toast(`まだ ${r.shortage} 部不足しています`, 'error');
    reload();
  });
  el.querySelector('#sd')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const d = formData(f);
    const body = { version: w.version, action: d.action, note: d.note };
    if (d.action === 'REPRINT') {
      body.reprintQuantity = d.reprintQuantity;
      const slot = readSlot(f, eqs, 'sd_');
      if (slot) body.reservation = slot;
    }
    await run(() => api.post(`/work-orders/${id}/shortage-decision`, body), '不足時の対応を決定しました');
    reload();
  });
  el.querySelector('#edit')?.addEventListener('click', async () => {
    const users = await productionUsers();
    modal('指示内容の変更', html`
      <label>製造担当<select name="productionUserId"><option value="">（未定）</option>${options(users, w.productionUserId)}</select></label>
      <label>引渡予定日<input type="date" name="handoverDate" value="${w.handoverDate ?? ''}"></label>
      <label>加工指示<textarea name="processingInstruction" rows="2">${w.processingInstruction ?? ''}</textarea></label>
      <label>分納の指示<input name="splitInstruction" value="${w.splitInstruction ?? ''}"></label>
      <label>備考<textarea name="note" rows="2">${w.note ?? ''}</textarea></label>`, async (form) => {
      const d = formData(form);
      await run(() => api.patch(`/work-orders/${id}`, {
        version: w.version,
        productionUserId: d.productionUserId ? Number(d.productionUserId) : null,
        handoverDate: d.handoverDate ?? null,
        processingInstruction: d.processingInstruction ?? null,
        splitInstruction: d.splitInstruction ?? null,
        note: d.note ?? null,
      }), '変更しました');
      reload();
    });
  });
});
