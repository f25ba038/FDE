// 会計：仕訳（一覧・手入力・逆仕訳）／帳簿（仕訳帳・総勘定元帳・試算表・月次集計）／月次締め・CSV（SCR-090〜094）
import { register, menu, go, reload } from '../app.js';
import { api } from '../api.js';
import { html, h, raw, table, modal, run, toast, formData, options, yen, num, date, dateTime, today } from '../ui.js';

const ROLES = ['ACCOUNTING', 'ADMIN'];
const G = '会計';
menu('仕訳', '/journals', { roles: ROLES, group: G, order: 400 });
menu('帳簿・試算表', '/reports', { roles: ROLES, group: G, order: 410 });
menu('月次締め・CSV', '/periods', { roles: ROLES, group: G, order: 420 });

const SOURCE = {
  SALE: '売上', SALE_CANCEL: '売上取消', INVOICE_ADJUST: '請求端数調整', PAYMENT: '入金', PAYMENT_CANCEL: '入金取消',
  COST: '原価', MANUAL: '手入力', REVERSAL: '逆仕訳',
};
const SIDE = { DEBIT: '借方', CREDIT: '貸方' };
const CATEGORY = { ASSET: '資産', LIABILITY: '負債', EQUITY: '純資産', REVENUE: '収益', EXPENSE: '費用' };
const entries = (map) => Object.entries(map).map(([id, name]) => ({ id, name }));
const thisMonth = () => today().slice(0, 7);
const monthStart = () => thisMonth() + '-01';
const monthEnd = (p = thisMonth()) => {
  const [y, m] = p.split('-').map(Number);
  return `${p}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
const addMonths = (p, n) => {
  const [y, m] = p.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

function nav(base, obj) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null && v !== '') qs.append(k, v);
  const target = base + (qs.toString() ? '?' + qs : '');
  if (location.hash === '#' + target) reload(); else go(target);
}
const q = (query) => Object.fromEntries(query.entries());

function pager(res, base, query) {
  const pages = Math.max(1, Math.ceil((res.total || 0) / (res.pageSize || 20)));
  const link = (p) => { const o = q(query); o.page = p; return '#' + base + '?' + new URLSearchParams(o); };
  return h`<div class="toolbar"><span class="muted">全 ${num(res.total)} 件（${res.page} / ${pages} ページ）</span>
    ${res.page > 1 ? h`<a class="btn small" href="${link(res.page - 1)}">前へ</a>` : ''}
    ${res.page < pages ? h`<a class="btn small" href="${link(res.page + 1)}">次へ</a>` : ''}</div>`;
}

let accountCache = null;
async function accounts() {
  if (!accountCache) accountCache = (await api.get('/accounts')).items;
  return accountCache;
}
const accLabel = (a) => `${a.code} ${a.name}`;

/** 仕訳 1 件を借方・貸方の表で */
function journalLines(e) {
  const dr = e.lines.filter((l) => l.side === 'DEBIT');
  const cr = e.lines.filter((l) => l.side === 'CREDIT');
  const n = Math.max(dr.length, cr.length);
  const rows = Array.from({ length: n }, (_, i) => [dr[i], cr[i]]);
  return h`<table class="tbl"><thead><tr><th>借方科目</th><th class="num">借方金額</th><th>貸方科目</th><th class="num">貸方金額</th><th>摘要</th></tr></thead>
    <tbody>${rows.map(([d, c]) => h`<tr><td>${d ? `${d.accountCode} ${d.accountName}` : ''}</td><td class="num">${d ? yen(d.amount) : ''}</td>
      <td>${c ? `${c.accountCode} ${c.accountName}` : ''}</td><td class="num">${c ? yen(c.amount) : ''}</td>
      <td>${[d?.description, c?.description].filter(Boolean).join(' / ')}</td></tr>`)}</tbody></table>`;
}

// ================================================================ 仕訳一覧・手入力・逆仕訳
register('/journals', async ({ el, query }) => {
  const accs = await accounts();
  const qq = q(query);
  const res = await api.get('/journal-entries', {
    from: qq.from, to: qq.to, accountId: qq.accountId, sourceType: qq.sourceType, page: qq.page || 1, pageSize: 50,
  });
  el.innerHTML = html`<h2>仕訳</h2>
    <form class="toolbar" id="f">
      <label>日付 <input type="date" name="from" value="${qq.from ?? ''}"> 〜 <input type="date" name="to" value="${qq.to ?? ''}"></label>
      <select name="accountId"><option value="">すべての科目</option>${options(accs, qq.accountId, (a) => a.id, accLabel)}</select>
      <select name="sourceType"><option value="">すべての発生元</option>${options(entries(SOURCE), qq.sourceType)}</select>
      <button class="btn">検索</button>
      <button type="button" class="btn primary" id="new">手入力仕訳</button>
    </form>
    ${res.items.length === 0 ? h`<p class="empty">仕訳がありません</p>` : ''}
    ${res.items.map((e) => h`<div class="card">
      <div class="toolbar"><b>${e.journalNo}</b><span>${date(e.entryDate)}</span><span class="badge">${SOURCE[e.sourceType] ?? e.sourceType}</span>
        <span>${e.description}</span>
        ${e.reversalOfId ? h`<span class="muted">（仕訳 #${e.reversalOfId} の逆仕訳）</span>` : ''}
        ${e.reversedById ? h`<span class="badge st-CANCELLED">取消済（逆仕訳 #${e.reversedById}）</span>` : ''}
        <span class="muted">${e.createdByName ?? '自動'}・${dateTime(e.createdAt)}</span>
        ${e.sourceType === 'MANUAL' && !e.reversedById ? h`<button class="btn small danger" data-rev="${e.id}">逆仕訳で取消</button>` : ''}
      </div>
      ${journalLines(e)}</div>`)}
    ${pager(res, '/journals', query)}`;
  el.querySelector('#f').onsubmit = (ev) => { ev.preventDefault(); nav('/journals', formData(ev.target)); };
  el.querySelector('#new').onclick = () => manualJournal(accs);
  el.querySelectorAll('[data-rev]').forEach((b) => {
    b.onclick = () => {
      const e = res.items.find((x) => x.id === Number(b.dataset.rev));
      modal(`仕訳 ${e.journalNo} の逆仕訳`, html`
          <p>借方・貸方を入れ替えた仕訳を作り、元の仕訳を取り消します。</p>
          <label>逆仕訳の日付<input type="date" name="entryDate" value="${today() < e.entryDate ? e.entryDate : today()}" min="${e.entryDate}" required></label>
          <label>理由<textarea name="reason" required maxlength="500" rows="3"></textarea></label>`,
        async (f) => {
          await run(() => api.post(`/journal-entries/${e.id}/reverse`, { entryDate: f.entryDate.value, reason: f.reason.value.trim() }), '逆仕訳を作成しました');
          reload();
        }, '逆仕訳を作成');
    };
  });
});

function manualJournal(accs) {
  const active = accs.filter((a) => a.isActive);
  const lineRow = (side) => html`<tr>
    <td><select data-k="side">${options(entries(SIDE), side)}</select></td>
    <td><select data-k="accountId" required><option value="">科目を選択</option>${options(active, '', (a) => a.id, accLabel)}</select></td>
    <td><input type="number" data-k="amount" min="1" step="1" required style="width:9em"></td>
    <td><input data-k="description" maxlength="200"></td>
    <td><button type="button" class="btn small" data-rm>×</button></td></tr>`;
  const wrap = modal('手入力仕訳', html`
      <div class="row"><label>日付<input type="date" name="entryDate" value="${today()}" required></label>
        <label>摘要<input name="description" maxlength="200" required></label></div>
      <table class="tbl"><thead><tr><th>貸借</th><th>勘定科目</th><th>金額（円）</th><th>行摘要</th><th></th></tr></thead>
        <tbody id="lines">${raw(lineRow('DEBIT'))}${raw(lineRow('CREDIT'))}</tbody></table>
      <div class="toolbar"><button type="button" class="btn small" id="add">行を追加</button>
        <span>借方合計 <b id="dr">¥0</b> ／ 貸方合計 <b id="cr">¥0</b> <span id="diff"></span></span></div>`,
  async (f) => {
    const lines = [...f.querySelectorAll('#lines tr')].map((tr) => {
      const v = (k) => tr.querySelector(`[data-k=${k}]`).value;
      return { side: v('side'), accountId: Number(v('accountId')), amount: Number(v('amount')), description: v('description') || undefined };
    });
    const t = totals(f);
    if (lines.length < 2) { toast('2 行以上入力してください', 'error'); throw new Error('lines'); }
    if (!lines.some((l) => l.side === 'DEBIT') || !lines.some((l) => l.side === 'CREDIT')) { toast('借方と貸方の両方が必要です', 'error'); throw new Error('side'); }
    if (t.dr !== t.cr) { toast(`借方合計と貸方合計が一致しません（差額 ${yen(Math.abs(t.dr - t.cr))}）`, 'error'); throw new Error('balance'); }
    await run(() => api.post('/journal-entries', { entryDate: f.entryDate.value, description: f.description.value.trim(), lines }), '仕訳を登録しました');
    reload();
  }, '登録');
  const form = wrap.querySelector('form');
  const tbody = form.querySelector('#lines');
  function totals(f) {
    let dr = 0; let cr = 0;
    f.querySelectorAll('#lines tr').forEach((tr) => {
      const a = Number(tr.querySelector('[data-k=amount]').value) || 0;
      if (tr.querySelector('[data-k=side]').value === 'DEBIT') dr += a; else cr += a;
    });
    return { dr, cr };
  }
  const show = () => {
    const t = totals(form);
    form.querySelector('#dr').textContent = yen(t.dr);
    form.querySelector('#cr').textContent = yen(t.cr);
    const d = form.querySelector('#diff');
    d.textContent = t.dr === t.cr ? (t.dr ? '一致' : '') : `差額 ${yen(Math.abs(t.dr - t.cr))}`;
    d.style.color = t.dr === t.cr ? 'green' : 'crimson';
  };
  form.addEventListener('input', show);
  form.addEventListener('change', show);
  tbody.addEventListener('click', (ev) => {
    if (ev.target.matches('[data-rm]') && tbody.children.length > 2) { ev.target.closest('tr').remove(); show(); }
  });
  form.querySelector('#add').onclick = () => {
    const t = totals(form);
    tbody.insertAdjacentHTML('beforeend', lineRow(t.dr > t.cr ? 'CREDIT' : 'DEBIT'));
  };
}

// ================================================================ 帳簿（タブ切替）
const TABS = { journal: '仕訳帳', ledger: '総勘定元帳', trial: '残高試算表', summary: '月次集計' };

register('/reports', async ({ el, query }) => {
  const qq = q(query);
  const tab = TABS[qq.tab] ? qq.tab : 'trial';
  const tabs = h`<h2>帳簿・試算表</h2><div class="tabs">${Object.entries(TABS).map(([k, l]) =>
    h`<a href="#/reports?tab=${k}" class="${k === tab ? 'on' : ''}">${l}</a>`)}</div>`;
  const fileLinks = (path, params) => h`
    <a class="btn small" href="${api.fileUrl(path, { ...params, format: 'pdf' })}" target="_blank">PDF</a>
    <a class="btn small" href="${api.fileUrl(path, { ...params, format: 'xlsx' })}" target="_blank">Excel</a>`;
  const submit = () => { el.querySelector('#f').onsubmit = (ev) => { ev.preventDefault(); nav('/reports', { ...formData(ev.target), tab }); }; };

  if (tab === 'journal') {
    const from = qq.from || monthStart(); const to = qq.to || monthEnd();
    const res = await api.get('/reports/journal', { from, to });
    const sum = res.items.reduce((s, e) => s + e.lines.filter((l) => l.side === 'DEBIT').reduce((a, l) => a + l.amount, 0), 0);
    el.innerHTML = html`${tabs}
      <form class="toolbar" id="f"><label>期間 <input type="date" name="from" value="${from}" required> 〜 <input type="date" name="to" value="${to}" required></label>
        <button class="btn">表示</button>${fileLinks('/reports/journal', { from, to })}</form>
      ${table(res.items.flatMap((e) => e.lines.map((l, i) => ({ e, l, first: i === 0 }))), [
        { label: '日付', get: (r) => (r.first ? date(r.e.entryDate) : '') },
        { label: '仕訳番号', get: (r) => (r.first ? r.e.journalNo : '') },
        { label: '発生元', get: (r) => (r.first ? SOURCE[r.e.sourceType] ?? r.e.sourceType : '') },
        { label: '借方科目', get: (r) => (r.l.side === 'DEBIT' ? `${r.l.accountCode} ${r.l.accountName}` : '') },
        { label: '借方金額', get: (r) => (r.l.side === 'DEBIT' ? yen(r.l.amount) : ''), cls: 'num' },
        { label: '貸方科目', get: (r) => (r.l.side === 'CREDIT' ? `${r.l.accountCode} ${r.l.accountName}` : '') },
        { label: '貸方金額', get: (r) => (r.l.side === 'CREDIT' ? yen(r.l.amount) : ''), cls: 'num' },
        { label: '摘要', get: (r) => r.l.description ?? (r.first ? r.e.description : '') },
      ], 'この期間の仕訳はありません')}
      <p>仕訳 ${num(res.items.length)} 件・借方（＝貸方）合計 <b>${yen(sum)}</b></p>`;
    return submit();
  }

  if (tab === 'ledger') {
    const accs = await accounts();
    const accountId = qq.accountId || String(accs.find((a) => a.code === '1130')?.id ?? accs[0]?.id ?? '');
    const from = qq.from || monthStart(); const to = qq.to || monthEnd();
    const gl = accountId ? await api.get('/reports/general-ledger', { accountId, from, to }) : null;
    el.innerHTML = html`${tabs}
      <form class="toolbar" id="f">
        <select name="accountId">${options(accs, accountId, (a) => a.id, accLabel)}</select>
        <label>期間 <input type="date" name="from" value="${from}" required> 〜 <input type="date" name="to" value="${to}" required></label>
        <button class="btn">表示</button>${gl ? fileLinks('/reports/general-ledger', { accountId, from, to }) : ''}</form>
      ${gl ? h`<h3>${gl.accountCode} ${gl.accountName}（${date(gl.from)}〜${date(gl.to)}）</h3>
        <p>前期繰越 <b>${yen(gl.openingBalance)}</b></p>
        ${table(gl.rows, [
          { label: '日付', get: (r) => date(r.entryDate) },
          { label: '仕訳番号', get: (r) => r.journalNo },
          { label: '相手科目', get: (r) => r.counterAccountName },
          { label: '摘要', get: (r) => r.description },
          { label: '借方', get: (r) => (r.debit ? yen(r.debit) : ''), cls: 'num' },
          { label: '貸方', get: (r) => (r.credit ? yen(r.credit) : ''), cls: 'num' },
          { label: '残高', get: (r) => yen(r.balance), cls: 'num' },
        ], 'この期間の明細はありません')}
        <table class="props"><tr><th>借方合計</th><td class="num">${yen(gl.debitTotal)}</td></tr>
          <tr><th>貸方合計</th><td class="num">${yen(gl.creditTotal)}</td></tr>
          <tr><th>次期繰越</th><td class="num"><b>${yen(gl.closingBalance)}</b></td></tr></table>` : ''}`;
    return submit();
  }

  if (tab === 'summary') {
    const toPeriod = qq.toPeriod || thisMonth(); const fromPeriod = qq.fromPeriod || addMonths(toPeriod, -5);
    const res = await api.get('/reports/monthly-summary', { fromPeriod, toPeriod });
    el.innerHTML = html`${tabs}
      <form class="toolbar" id="f"><label>会計月 <input type="month" name="fromPeriod" value="${fromPeriod}" required> 〜 <input type="month" name="toPeriod" value="${toPeriod}" required></label>
        <button class="btn">表示</button></form>
      ${table(res.items, [
        { label: '会計月', get: (r) => r.period },
        { label: '売上', get: (r) => yen(r.salesAmount), cls: 'num' },
        { label: '原価', get: (r) => yen(r.costAmount), cls: 'num' },
        { label: '粗利', get: (r) => yen(r.grossProfit), cls: 'num' },
        { label: '粗利率', get: (r) => (r.grossProfitRate ?? 0).toFixed(1) + '%', cls: 'num' },
        { label: '売掛金残高', get: (r) => yen(r.receivableBalance), cls: 'num' },
        { label: '受注件数', get: (r) => num(r.orderCount), cls: 'num' },
        { label: '刷り直し件数', get: (r) => num(r.reprintCount), cls: 'num' },
        { label: '納期遵守率', get: (r) => (r.onTimeDeliveryRate == null ? '—' : r.onTimeDeliveryRate + '%'), cls: 'num' },
      ])}
      <p class="muted">売上・原価は仕訳ベース（見込み原価は含みません）。売掛金残高は試算表の売掛金残高です。</p>`;
    return submit();
  }

  // 残高試算表
  const period = qq.period || thisMonth();
  const tb = await api.get('/reports/trial-balance', { period });
  el.innerHTML = html`${tabs}
    <form class="toolbar" id="f"><label>会計月 <input type="month" name="period" value="${period}" required></label>
      <button class="btn">表示</button>${fileLinks('/reports/trial-balance', { period })}</form>
    ${tb.isBalanced ? h`<p class="notice">貸借は一致しています。</p>` : h`<div class="error-box">貸借が一致していません。</div>`}
    ${table(tb.rows, [
      { label: 'コード', get: (r) => r.accountCode },
      { label: '勘定科目', get: (r) => h`<a href="#/reports?tab=ledger&accountId=${r.accountId}&from=${period}-01&to=${monthEnd(period)}">${r.accountName}</a>` },
      { label: '区分', get: (r) => CATEGORY[r.category] ?? r.category },
      { label: '前月繰越', get: (r) => yen(r.openingBalance), cls: 'num' },
      { label: '借方', get: (r) => yen(r.debitTotal), cls: 'num' },
      { label: '貸方', get: (r) => yen(r.creditTotal), cls: 'num' },
      { label: '当月残高', get: (r) => yen(r.closingBalance), cls: 'num' },
    ], 'この月の残高はありません')}
    <table class="props"><tr><th>借方合計</th><td class="num">${yen(tb.debitTotal)}</td><th>貸方合計</th><td class="num">${yen(tb.creditTotal)}</td></tr>
      <tr><th>借方残合計</th><td class="num">${yen(tb.closingDebitTotal)}</td><th>貸方残合計</th><td class="num">${yen(tb.closingCreditTotal)}</td></tr></table>`;
  submit();
});

// ================================================================ 月次締め・CSV（SCR-094）
register('/periods', async ({ el, me, query }) => {
  const res = await api.get('/accounting-periods');
  const isAdmin = me.role === 'ADMIN';
  const qq = q(query);
  const exFrom = qq.from || monthStart(); const exTo = qq.to || monthEnd();
  el.innerHTML = html`<h2>月次締め</h2>
    <form class="toolbar" id="add"><label>会計月 <input type="month" name="period" value="${thisMonth()}" required></label>
      <button class="btn">この月の警告を確認・締める</button></form>
    ${table(res.items, [
      { label: '会計月', get: (p) => p.period },
      { label: '状態', get: (p) => (p.status === 'CLOSED' ? h`<span class="badge st-COMPLETED">締め済</span>` : h`<span class="badge st-RECEIVED">未締め</span>`) },
      { label: '締め', get: (p) => (p.closedAt ? `${p.closedByName ?? ''} ${dateTime(p.closedAt)}` : '') },
      { label: '直近の締め解除', get: (p) => (p.reopenedAt ? `${p.reopenedByName ?? ''} ${dateTime(p.reopenedAt)}：${p.reopenReason ?? ''}` : '') },
      { label: '', get: (p) => h`<button class="btn small" data-warn="${p.period}">警告確認</button>
        ${p.status !== 'CLOSED' ? h`<button class="btn small primary" data-close="${p.period}">締める</button>` : ''}
        ${p.status === 'CLOSED' && isAdmin ? h`<button class="btn small danger" data-reopen="${p.period}">締め解除</button>` : ''}` },
    ], '会計月がありません')}
    <div id="warn"></div>
    ${!isAdmin ? h`<p class="muted">締め解除は管理者だけが行えます。</p>` : ''}
    <h2>会計ソフト向け CSV 出力</h2>
    <form class="toolbar" id="csv">
      <label>期間 <input type="date" name="from" value="${exFrom}" required> 〜 <input type="date" name="to" value="${exTo}" required></label>
      <select name="format"><option value="yayoi">弥生会計形式</option><option value="generic">汎用形式</option></select>
      <button class="btn primary">CSV をダウンロード</button>
    </form>`;

  const warnBox = el.querySelector('#warn');
  const loadWarnings = (period) => api.get(`/accounting-periods/${period}/warnings`);
  const warnHtml = (w) => (w.hasWarnings
    ? h`<div class="notice"><b>${w.period} の締め前の確認事項</b><ul>${w.items.map((i) => h`<li>${i.message}（${yen(i.amount)}）</li>`)}</ul>
        <p class="muted">警告があっても締めることはできます。</p></div>`
    : h`<p class="notice">${w.period}：確認事項はありません。</p>`);

  el.querySelectorAll('[data-warn]').forEach((b) => {
    b.onclick = async () => { const w = await run(() => loadWarnings(b.dataset.warn)).catch(() => null); if (w) warnBox.innerHTML = html`${warnHtml(w)}`; };
  });
  const closeFlow = async (period) => {
    const w = await run(() => loadWarnings(period)).catch(() => null);
    if (!w) return;
    modal(`${period} を締める`, html`${warnHtml(w)}<p>締めた月の日付では仕訳を作れなくなります。締めますか？</p>`, async () => {
      await run(() => api.post(`/accounting-periods/${period}/close`), `${period} を締めました`);
      reload();
    }, '締める');
  };
  el.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => closeFlow(b.dataset.close); });
  el.querySelector('#add').onsubmit = (ev) => { ev.preventDefault(); closeFlow(ev.target.period.value); };
  el.querySelectorAll('[data-reopen]').forEach((b) => {
    b.onclick = () => modal(`${b.dataset.reopen} の締め解除`, html`<p>締めを解除すると、この月の仕訳を再び作れるようになります。</p>
        <label>理由<textarea name="reason" required maxlength="500" rows="3"></textarea></label>`,
    async (f) => {
      await run(() => api.post(`/accounting-periods/${b.dataset.reopen}/reopen`, { reason: f.reason.value.trim() }), '締めを解除しました');
      reload();
    }, '解除する');
  });
  el.querySelector('#csv').onsubmit = (ev) => {
    ev.preventDefault();
    const d = formData(ev.target);
    if (d.from > d.to) { toast('期間の指定が逆です', 'error'); return; }
    window.open(api.fileUrl('/exports/journals', { from: d.from, to: d.to, format: d.format }), '_blank');
  };
});
