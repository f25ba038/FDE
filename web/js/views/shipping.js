// 出荷：出荷一覧・出荷登録・出荷詳細（確定／取消／送り状／納品明細）・納品明細一覧
import { register, menu, go, reload } from '../app.js';
import { api } from '../api.js';
import { html, h, raw, table, modal, run, formData, options, badge, num, date, dateTime, today } from '../ui.js';

const G = '出荷';
menu('出荷一覧', '/shipments', { roles: ['SHIPPING', 'SALES'], group: G, order: 400 });
menu('納品明細', '/delivery-notes', { roles: ['SALES', 'SHIPPING'], group: G, order: 410 });

const SH_STATUS = { PLANNED: '出荷予定', SHIPPED: '出荷済', CANCELLED: '取消' };
const canShip = (me) => ['SHIPPING', 'ADMIN'].includes(me.role);
const canNote = (me) => ['SALES', 'SHIPPING', 'ADMIN'].includes(me.role);
const canSend = (me) => ['SALES', 'ADMIN'].includes(me.role);
const entries = (o) => Object.entries(o).map(([id, name]) => ({ id, name }));

function pager(res, query, base) {
  const pages = Math.max(1, Math.ceil(res.total / res.pageSize));
  if (pages <= 1) return '';
  const q = (p) => { const u = new URLSearchParams(query); u.set('page', p); return `#${base}?${u}`; };
  return h`<div class="toolbar">${res.page > 1 ? h`<a class="btn small" href="${q(res.page - 1)}">前へ</a>` : ''}
    <span class="muted">${res.page} / ${pages}（${res.total}件）</span>
    ${res.page < pages ? h`<a class="btn small" href="${q(res.page + 1)}">次へ</a>` : ''}</div>`;
}

// ================= 出荷一覧・出荷登録（SCR-070） =================
register('/shipments', async ({ el, query, me }) => {
  const status = query.get('status') ?? '';
  const from = query.get('from') || '';
  const to = query.get('to') || '';
  const page = query.get('page') || 1;
  const res = await api.get('/shipments', { status, from, to, page, pageSize: 50 });
  el.innerHTML = html`<h2>出荷一覧</h2>
  <form class="toolbar" id="f">
    <label>状態<select name="status"><option value="">すべて</option>${options(entries(SH_STATUS), status)}</select></label>
    <label>出荷日<input type="date" name="from" value="${from}"></label>〜<input type="date" name="to" value="${to}">
    <button class="btn small">絞り込み</button>
    ${canShip(me) ? h`<button type="button" class="btn primary small" id="new">出荷を登録</button>` : ''}
  </form>
  ${table(res.items, [
    { label: '出荷番号', get: (s) => h`<a href="#/shipments/${s.id}">${s.shipmentNo}</a>` },
    { label: '受注', get: (s) => h`<a href="#/orders/${s.orderId}">${s.orderNo}</a>` },
    { label: '案件', get: (s) => h`<a href="#/cases/${s.caseId}">${s.caseTitle}</a><br><span class="muted">${s.customerName}</span>` },
    { label: '回', get: (s) => `第${s.splitNo}回` },
    { label: '状態', get: (s) => badge(s.status, SH_STATUS) },
    { label: '出荷日', get: (s) => date(s.shipmentDate) },
    { label: '数量', cls: 'num', get: (s) => num(s.quantity) },
    { label: '受注数', cls: 'num', get: (s) => num(s.orderedQuantity) },
    { label: '残数', cls: 'num', get: (s) => num(s.remainingAfter) },
    { label: '納品先', get: (s) => s.deliveryAddressName },
    { label: '配送', get: (s) => h`${s.carrierName ?? '—'}<br><span class="muted">${s.trackingNo ?? ''}</span>` },
    { label: '納品明細', get: (s) => (s.deliveryNoteId ? '作成済' : '—') },
  ], '出荷はありません')}
  ${pager(res, query, '/shipments')}`;
  el.querySelector('#f').onsubmit = (ev) => {
    ev.preventDefault();
    const d = formData(ev.target);
    go(`/shipments?${new URLSearchParams(Object.entries(d).filter(([, v]) => v !== undefined))}`);
  };
  el.querySelector('#new')?.addEventListener('click', () => newShipment());
  const pre = query.get('new');
  if (pre && canShip(me)) newShipment(Number(pre));
});

async function newShipment(orderId) {
  const [orders, carriers] = await Promise.all([
    api.get('/orders', { hasRemaining: 'true', pageSize: 100 }),
    api.get('/carriers'),
  ]);
  const list = orders.items;
  if (orderId && !list.some((o) => o.id === orderId)) list.unshift(await api.get(`/orders/${orderId}`));
  const w = modal('出荷の登録', html`
    <label>受注<select name="orderId" required><option value="">（選んでください）</option>
      ${options(list, orderId ?? '', (o) => o.id, (o) => `${o.orderNo} ${o.customerName} ${o.caseTitle}（残 ${o.remainingQuantity}）`)}</select></label>
    <div data-prog class="muted"></div>
    <div class="row"><label>出荷日<input type="date" name="shipmentDate" required value="${today()}"></label>
    <label>数量<input type="number" name="quantity" required min="1"></label></div>
    <label>納品先<select name="deliveryAddressId" required></select></label>
    <div class="row"><label>配送業者<select name="carrierId"><option value="">（未定）</option>${options(carriers, carriers[0]?.id)}</select></label>
    <label>送り状番号<input name="trackingNo" maxlength="50"></label></div>
    <label>次回出荷予定日（分納のとき）<input type="date" name="nextScheduledDate"></label>
    <label>備考<textarea name="note" rows="2"></textarea></label>`, async (form) => {
    const d = formData(form);
    const body = {
      orderId: Number(d.orderId),
      shipmentDate: d.shipmentDate,
      quantity: d.quantity,
      deliveryAddressId: Number(d.deliveryAddressId),
      carrierId: d.carrierId ? Number(d.carrierId) : null,
      trackingNo: d.trackingNo ?? null,
      nextScheduledDate: d.nextScheduledDate ?? null,
      note: d.note ?? null,
    };
    const s = await run(() => api.post('/shipments', body), '出荷を登録しました');
    go(`/shipments/${s.id}`);
  }, '登録');
  const form = w.querySelector('form');
  const onOrder = async () => {
    const o = list.find((x) => x.id === Number(form.orderId.value));
    const prog = w.querySelector('[data-prog]');
    const sel = form.deliveryAddressId;
    if (!o) { prog.textContent = ''; sel.innerHTML = ''; return; }
    const [p, addrs] = await Promise.all([
      api.get(`/orders/${o.id}/progress`),
      api.get(`/customers/${o.customerId}/delivery-addresses`),
    ]);
    prog.innerHTML = html`受注 ${num(p.orderedQuantity)}・良品 ${num(p.goodQuantityTotal)}・出荷済 ${num(p.shippedQuantityTotal)}・残 <b>${num(p.remainingQuantity)}</b>・出荷可能 <b>${num(p.shippableQuantity)}</b>`;
    form.quantity.value = Math.max(1, Math.min(p.remainingQuantity, p.shippableQuantity || p.remainingQuantity));
    sel.innerHTML = html`${options(addrs.items.filter((a) => a.isActive), o.deliveryAddressId)}`;
  };
  form.orderId.onchange = onOrder;
  if (orderId) onOrder();
}

// ================= 出荷詳細 =================
register('/shipments/:id', async ({ el, params, me }) => {
  const id = params.id;
  const [s, notes] = await Promise.all([
    api.get(`/shipments/${id}`),
    api.get('/delivery-notes', { shipmentId: id, pageSize: 100 }),
  ]);
  const planned = s.status === 'PLANNED';
  const live = s.status !== 'CANCELLED';
  el.innerHTML = html`<h2>出荷 ${s.shipmentNo} ${badge(s.status, SH_STATUS)}</h2>
  <p><a href="#/orders/${s.orderId}">受注 ${s.orderNo}</a> ／ <a href="#/cases/${s.caseId}">案件 ${s.caseTitle}</a> ／ <a href="#/shipments">出荷一覧へ</a></p>
  <div class="actions">
    ${canShip(me) && planned ? h`<button class="btn primary" id="confirm">出荷を確定</button> <button class="btn" id="edit">変更</button>` : ''}
    ${canShip(me) && live ? h`<a class="btn" href="${api.fileUrl(`/shipments/${s.id}/label`)}" target="_blank">送り状ラベル</a>` : ''}
    ${canNote(me) && live ? h`<button class="btn" id="note">納品明細を作成</button>` : ''}
    ${canShip(me) && live ? h`<button class="btn danger" id="cancel">取消</button>` : ''}
  </div>
  <div class="card"><dl class="props">
    <dt>顧客</dt><dd>${s.customerName}</dd>
    <dt>回</dt><dd>第${s.splitNo}回</dd>
    <dt>出荷日</dt><dd>${date(s.shipmentDate)}</dd>
    <dt>数量</dt><dd>${num(s.quantity)}</dd>
    <dt>受注数</dt><dd>${num(s.orderedQuantity)}</dd>
    <dt>前回までの出荷</dt><dd>${num(s.previousTotal)}</dd>
    <dt>出荷後の残数</dt><dd>${num(s.remainingAfter)}</dd>
    <dt>納品先</dt><dd>${s.deliveryAddressName}</dd>
    <dt>配送業者</dt><dd>${s.carrierName ?? '—'}</dd>
    <dt>送り状番号</dt><dd>${s.trackingNo ?? '—'}</dd>
    <dt>次回出荷予定</dt><dd>${date(s.nextScheduledDate)}</dd>
    <dt>確定日時</dt><dd>${dateTime(s.confirmedAt)}</dd>
    ${s.cancelledReason ? h`<dt>取消理由</dt><dd>${s.cancelledReason}</dd>` : ''}
    <dt>備考</dt><dd>${s.note ?? '—'}</dd></dl></div>
  <div class="card"><h3>納品明細</h3>${noteTable(notes.items, me)}</div>`;

  bindNoteButtons(el);
  el.querySelector('#confirm')?.addEventListener('click', () => {
    modal('出荷の確定', html`<p>${s.shipmentNo}：${num(s.quantity)} 部を出荷済みにします。売上が計上されます。</p>
      <label>送り状番号<input name="trackingNo" maxlength="50" value="${s.trackingNo ?? ''}"></label>`, async (form) => {
      const d = formData(form);
      await run(() => api.post(`/shipments/${id}/confirm`, { version: s.version, ...(d.trackingNo ? { trackingNo: d.trackingNo } : {}) }), '出荷を確定しました');
      reload();
    }, '確定する');
  });
  el.querySelector('#cancel')?.addEventListener('click', () => {
    modal('出荷の取消', html`${s.status === 'SHIPPED' ? h`<p class="notice">出荷済みの取消です。売上も取り消されます。</p>` : ''}
      <label>理由<input name="reason" required maxlength="500"></label>`, async (form) => {
      await run(() => api.post(`/shipments/${id}/cancel`, { version: s.version, reason: formData(form).reason }), '出荷を取り消しました');
      reload();
    }, '取消する');
  });
  el.querySelector('#edit')?.addEventListener('click', async () => {
    const [carriers, addrs] = await Promise.all([
      api.get('/carriers'),
      api.get(`/orders/${s.orderId}`).then((o) => api.get(`/customers/${o.customerId}/delivery-addresses`)),
    ]);
    modal('出荷の変更', html`
      <div class="row"><label>出荷日<input type="date" name="shipmentDate" required value="${s.shipmentDate}"></label>
      <label>数量<input type="number" name="quantity" required min="1" value="${s.quantity}"></label></div>
      <label>納品先<select name="deliveryAddressId">${options(addrs.items, s.deliveryAddressId)}</select></label>
      <div class="row"><label>配送業者<select name="carrierId"><option value="">（未定）</option>${options(carriers, s.carrierId)}</select></label>
      <label>送り状番号<input name="trackingNo" maxlength="50" value="${s.trackingNo ?? ''}"></label></div>
      <label>次回出荷予定日<input type="date" name="nextScheduledDate" value="${s.nextScheduledDate ?? ''}"></label>
      <label>備考<textarea name="note" rows="2">${s.note ?? ''}</textarea></label>`, async (form) => {
      const d = formData(form);
      await run(() => api.patch(`/shipments/${id}`, {
        version: s.version,
        shipmentDate: d.shipmentDate,
        quantity: d.quantity,
        deliveryAddressId: Number(d.deliveryAddressId),
        carrierId: d.carrierId ? Number(d.carrierId) : null,
        trackingNo: d.trackingNo ?? null,
        nextScheduledDate: d.nextScheduledDate ?? null,
        note: d.note ?? null,
      }), '変更しました');
      reload();
    });
  });
  el.querySelector('#note')?.addEventListener('click', async () => {
    const formats = await api.get('/delivery-note-formats');
    const def = formats.find((f) => f.isDefault);
    modal('納品明細の作成', html`
      <label>書式<select name="formatId"><option value="">（顧客の既定／標準）</option>${options(formats, '', (f) => f.id, (f) => f.name + (f.isDefault ? '（標準）' : ''))}</select></label>
      <p class="muted">${def ? `指定しない場合は顧客の書式、なければ「${def.name}」で作ります。` : ''}</p>`, async (form) => {
      const d = formData(form);
      await run(() => api.post(`/shipments/${id}/delivery-notes`, d.formatId ? { formatId: Number(d.formatId) } : {}), '納品明細を作成しました');
      reload();
    }, '作成');
  });
});

function noteTable(items, me) {
  return table(items, [
    { label: '出荷', get: (n) => h`<a href="#/shipments/${n.shipmentId}">${n.shipmentNo}</a>` },
    { label: 'ファイル', get: (n) => h`<a href="${api.fileUrl(`/delivery-notes/${n.id}/file`)}" target="_blank">${n.fileName}</a>` },
    { label: '書式', get: (n) => n.formatName },
    { label: '受注数', cls: 'num', get: (n) => num(n.orderedQuantity) },
    { label: '今回', cls: 'num', get: (n) => num(n.thisQuantity) },
    { label: '前回まで', cls: 'num', get: (n) => num(n.previousTotal) },
    { label: '残数', cls: 'num', get: (n) => num(n.remainingQuantity) },
    { label: '作成日時', get: (n) => dateTime(n.generatedAt) },
    { label: '送付', get: (n) => (n.sentAt ? dateTime(n.sentAt)
      : canSend(me) ? h`<button class="btn small primary" data-send="${n.id}">送付</button>` : raw('<span class="muted">未送付</span>')) },
  ], '納品明細はまだありません');
}

function bindNoteButtons(el) {
  el.querySelectorAll('[data-send]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('納品明細を顧客に送付しますか？（顧客と担当営業に通知されます）')) return;
      b.disabled = true;
      try { await run(() => api.post(`/delivery-notes/${b.dataset.send}/send`), '送付しました'); reload(); } catch { b.disabled = false; }
    };
  });
}

// ================= 納品明細一覧（SCR-072） =================
register('/delivery-notes', async ({ el, query, me }) => {
  const sent = query.get('sent') ?? '';
  const page = query.get('page') || 1;
  const res = await api.get('/delivery-notes', { sent, page, pageSize: 50 });
  el.innerHTML = html`<h2>納品明細</h2>
  <div class="toolbar"><label>送付<select id="sent"><option value="">すべて</option>
    <option value="false" ${sent === 'false' ? raw('selected') : ''}>未送付</option>
    <option value="true" ${sent === 'true' ? raw('selected') : ''}>送付済</option></select></label>
    <span class="muted">作成は出荷詳細から行います。</span></div>
  ${noteTable(res.items, me)}
  ${pager(res, query, '/delivery-notes')}`;
  el.querySelector('#sent').onchange = (e) => go(`/delivery-notes?sent=${e.target.value}`);
  bindNoteButtons(el);
});
