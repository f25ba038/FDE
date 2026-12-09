// PrintLink — SCR-010 トップ（ダッシュボード）：やることリスト・状態別件数・納期が近い案件・通知
import { register, menu, reload } from '../app.js';
import { api } from '../api.js';
import { html, h, table, run, badge, num, date, dateTime, CASE_STATUS } from '../ui.js';

menu('ダッシュボード', '/dashboard', { group: '業務', order: 1 });

/** 確定 > 回答 > 希望 の順で有効な納期 */
const dueOf = (c) => c.confirmedDueDate ?? c.answeredDueDate ?? c.requestedDueDate;

/** 案件 ID があれば案件詳細へ、なければ API が示す画面へ */
const taskHref = (t) => (t.caseId ? `#/cases/${t.caseId}` : `#${t.linkPath}`);

register('/dashboard', async ({ el, query }) => {
  const showAll = query.get('allNotifications') === '1';
  const [summary, tasks, notes] = await Promise.all([
    api.get('/dashboard/summary'),
    api.get('/me/tasks'),
    api.get('/notifications', { unreadOnly: showAll ? undefined : 'true', pageSize: 50 }),
  ]);

  const statusCounts = summary.statusCounts ?? [];
  const kpis = [
    ['承認待ちの見積', summary.pendingApprovalCount],
    ['未請求の売上', summary.uninvoicedSalesCount],
    ['未入金の請求', summary.unpaidInvoiceCount],
    ['入金期日超過', summary.overdueInvoiceCount],
  ];

  el.innerHTML = html`<h2>ダッシュボード</h2>

  <section class="card">
    <h3>やることリスト（${tasks.items.length}）</h3>
    ${table(tasks.items, [
      { label: 'やること', get: (t) => h`<a href="${taskHref(t)}">${t.title}</a>` },
      { label: '案件番号', get: (t) => (t.caseId ? h`<a href="#/cases/${t.caseId}">${t.caseNo}</a>` : '—') },
      { label: '顧客', get: (t) => t.customerName ?? '—' },
      { label: '期日', get: (t) => date(t.dueDate) },
    ], 'いまやることはありません')}
  </section>

  <section class="card">
    <h3>状態別の案件数</h3>
    ${statusCounts.length
      ? h`<div class="grid">${statusCounts.map((s) => h`<a class="kpi" href="#/cases?status=${s.status}">
          <div class="l">${CASE_STATUS[s.status] ?? s.status}</div><div class="v">${num(s.count)}</div></a>`)}</div>`
      : h`<p class="empty">案件がありません</p>`}
    <div class="grid" style="margin-top:12px">${kpis.map(([l, v]) => h`<div class="kpi"><div class="l">${l}</div><div class="v">${num(v)}</div></div>`)}</div>
  </section>

  <section class="card">
    <h3>納期が近い案件（3営業日以内・未出荷）（${summary.dueSoonCases.length}）</h3>
    ${table(summary.dueSoonCases, [
      { label: '案件番号', get: (c) => h`<a href="#/cases/${c.id}">${c.caseNo}</a>` },
      { label: '件名', get: (c) => c.title },
      { label: '顧客', get: (c) => c.customerName },
      { label: '納期', get: (c) => date(dueOf(c)) },
      { label: '部数', get: (c) => num(c.quantity), cls: 'num' },
      { label: '担当営業', get: (c) => c.salesUserName ?? '—' },
      { label: '状態', get: (c) => badge(c.status) },
    ], '納期が近い案件はありません')}
  </section>

  <section class="card">
    <div class="toolbar"><h3>通知（未読 ${notes.unreadCount}）</h3><span class="spacer"></span>
      <a class="btn small" href="${showAll ? '#/dashboard' : '#/dashboard?allNotifications=1'}">${showAll ? '未読だけ表示' : '既読も表示'}</a>
      ${notes.unreadCount > 0 ? h`<button class="btn small" id="readAll">すべて既読にする</button>` : ''}</div>
    ${table(notes.items, [
      { label: '日時', get: (n) => dateTime(n.createdAt) },
      { label: '内容', get: (n) => h`${n.linkPath || n.caseId ? h`<a href="${n.caseId ? `#/cases/${n.caseId}` : `#${n.linkPath}`}">${n.title}</a>` : h`<b>${n.title}</b>`}
        ${n.body ? h`<div class="muted">${n.body}</div>` : ''}` },
      { label: '', get: (n) => (n.readAt ? h`<span class="muted">既読</span>` : h`<button class="btn small" data-read="${n.id}">既読にする</button>`) },
    ], showAll ? '通知はありません' : '未読の通知はありません')}
  </section>`;

  el.querySelectorAll('[data-read]').forEach((b) => {
    b.onclick = async () => {
      b.disabled = true;
      try { await run(() => api.post(`/notifications/${b.dataset.read}/read`)); reload(); } catch { b.disabled = false; }
    };
  });
  const all = el.querySelector('#readAll');
  if (all) all.onclick = async () => {
    all.disabled = true;
    try { await run(() => api.post('/notifications/read-all'), 'すべて既読にしました'); reload(); } catch { all.disabled = false; }
  };
});
