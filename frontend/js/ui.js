/* PrintLink — 画面共通の部品（ルーター・モーダル・通知・バッジなど） */
(function (PL) {
  'use strict';
  const { esc, fmtDate, diffDays, today } = PL.h;
  const S = PL.store;
  const ui = PL.ui = {};
  PL.views = PL.views || {};

  ui.$ = (sel, root = document) => root.querySelector(sel);
  ui.$$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  ui.formData = form => { const o = {}; new FormData(form).forEach((v, k) => { o[k] = typeof v === 'string' ? v.trim() : v; }); return o; };
  ui.go = hash => { if (location.hash === hash) ui.render(); else location.hash = hash; };

  /* ---------- 通知 ---------- */
  ui.toast = (msg, kind = 'ok') => {
    const el = document.createElement('div');
    el.className = 'toast ' + kind; el.textContent = msg;
    ui.$('#toast-root').appendChild(el);
    setTimeout(() => el.classList.add('hide'), 2600);
    setTimeout(() => el.remove(), 3100);
  };

  /* ---------- モーダル ---------- */
  ui.modal = (title, bodyHtml, onMount, { wide = false } = {}) => {
    const root = ui.$('#modal-root');
    root.innerHTML = `<div class="modal-back"><div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
      <div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="閉じる">×</button></div>
      <div class="modal-body">${bodyHtml}</div></div></div>`;
    const close = () => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    ui.$$('[data-close]', root).forEach(b => b.addEventListener('click', close));
    ui.$('.modal-back', root).addEventListener('mousedown', e => { if (e.target.classList.contains('modal-back')) close(); });
    const modalEl = ui.$('.modal', root);
    if (onMount) onMount(modalEl, close);
    const first = ui.$('input:not([type=hidden]),select,textarea', modalEl); if (first) first.focus();
    return close;
  };
  ui.confirm = (title, message, onOk, { okLabel = '実行する', danger = false, input = null } = {}) => {
    ui.modal(title, `<p>${message}</p>${input ? `<label class="field"><span>${esc(input)}</span><input name="v" required></label>` : ''}
      <div class="modal-actions"><button class="btn ghost" data-close>キャンセル</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(okLabel)}</button></div>`,
    (m, close) => {
      ui.$('[data-ok]', m).addEventListener('click', () => {
        const v = input ? ui.$('input[name=v]', m).value.trim() : null;
        if (input && !v) { ui.$('input[name=v]', m).focus(); return; }
        close(); onOk(v);
      });
    });
  };

  /* ---------- 表示部品 ---------- */
  const STATUS_CLASS = {
    '受付': 's-new', '納期確認中': 's-check', '見積作成中': 's-quote', '承認待ち': 's-approve', '見積送付済': 's-sent',
    '受注済': 's-order', '製造中': 's-prod', '出荷待ち': 's-ship', '分納中': 's-split', '出荷済': 's-shipped', '完了': 's-done', '失注': 's-lost',
  };
  ui.badge = (status, label) => `<span class="badge ${STATUS_CLASS[status] || ''}">${esc(label || status)}</span>`;
  ui.deptTag = d => d ? `<span class="dept d-${esc(d)}">${esc(d)}</span>` : '';
  ui.dueTag = (iso, open = true) => {
    if (!iso) return '<span class="muted">—</span>';
    const n = diffDays(today(), iso);
    let cls = '', note = '';
    if (open) {
      if (n < 0) { cls = 'due-over'; note = `${-n}日超過`; }
      else if (n <= 3) { cls = 'due-soon'; note = n === 0 ? '今日' : `あと${n}日`; }
    }
    return `<span class="due ${cls}">${fmtDate(iso)}${note ? `<small>${note}</small>` : ''}</span>`;
  };
  ui.progress = (value, max, label) => {
    const pct = max ? Math.min(100, Math.round(value / max * 100)) : 0;
    return `<div class="progress" title="${esc(label || '')}"><div style="width:${pct}%"></div></div>`;
  };
  ui.stepper = c => {
    const idx = PL.C.STAGES.findIndex(s => s.statuses.includes(c.status));
    if (c.status === '失注') return `<div class="stepper lost">この案件は失注しました</div>`;
    return `<ol class="stepper">${PL.C.STAGES.map((s, i) => `<li class="${i < idx ? 'done' : i === idx ? 'current' : ''}">${s.name}</li>`).join('')}</ol>`;
  };
  ui.empty = msg => `<div class="empty">${esc(msg)}</div>`;
  ui.caseLink = c => `<a href="#/case/${esc(c.id)}" class="mono">${esc(c.id)}</a>`;
  ui.denied = dept => `<div class="notice warn">この操作は${esc(dept)}の担当者だけが行えます。右上の「ログイン中」で切り替えてください。</div>`;

  /** 工程（設備×日数）を組み立てる部品。steps を返す getSteps を持つ */
  ui.stepEditor = (container, steps) => {
    const eqOpts = sel => [
      ...['印刷'].map(k => `<option value="kind:${k}" ${sel === 'kind:' + k ? 'selected' : ''}>${k}機（最も早く空く機械）</option>`),
      ...S.state.equipment.map(e => `<option value="${e.id}" ${sel === e.id ? 'selected' : ''}>${esc(e.name)}</option>`),
    ].join('');
    const draw = () => {
      container.innerHTML = `<table class="tbl compact steps"><thead><tr><th>順</th><th>設備・外注先</th><th>日数</th><th></th></tr></thead><tbody>
        ${steps.map((s, i) => `<tr><td>${i + 1}</td><td><select data-i="${i}" data-k="equipId">${eqOpts(s.equipId)}</select></td>
        <td><input type="number" min="1" max="30" value="${s.days}" data-i="${i}" data-k="days" class="w-num"></td>
        <td><button type="button" class="icon-btn" data-del="${i}" title="削除">×</button></td></tr>`).join('')}
        </tbody></table><button type="button" class="btn ghost small" data-add>＋ 工程を追加</button>`;
      ui.$$('[data-k]', container).forEach(el => el.addEventListener('change', () => {
        const s = steps[el.dataset.i]; s[el.dataset.k] = el.dataset.k === 'days' ? Math.max(1, Number(el.value) || 1) : el.value;
        container.dispatchEvent(new Event('stepschange'));
      }));
      ui.$$('[data-del]', container).forEach(b => b.addEventListener('click', () => { steps.splice(Number(b.dataset.del), 1); draw(); container.dispatchEvent(new Event('stepschange')); }));
      ui.$('[data-add]', container).addEventListener('click', () => { steps.push({ equipId: 'CUT', days: 1 }); draw(); container.dispatchEvent(new Event('stepschange')); });
    };
    draw();
    return { getSteps: () => steps.filter(s => s.equipId) };
  };
  /** 予定案の表示 */
  ui.planTable = (sched, compareDue, compareLabel = '希望納期') => {
    if (!sched) return `<div class="notice warn">1年以内に空きが見つかりません。</div>`;
    const late = compareDue && sched.due > compareDue;
    return `<table class="tbl compact"><thead><tr><th>設備</th><th>開始</th><th>終了</th></tr></thead><tbody>
      ${sched.plan.map(p => `<tr><td>${esc(S.equip(p.equipId).name)}</td><td>${fmtDate(p.start)}</td><td>${fmtDate(p.end)}</td></tr>`).join('')}
      </tbody></table>
      <div class="plan-result ${late ? 'late' : 'ok'}">回答できる納期：<strong>${fmtDate(sched.due)}</strong>
      ${compareDue ? (late ? `（${compareLabel} ${fmtDate(compareDue)} に間に合いません → 代替納期として提示）` : `（${compareLabel} ${fmtDate(compareDue)} に間に合います）`) : ''}</div>`;
  };

  /* ---------- ナビゲーション ---------- */
  const NAV = {
    common: [['#/dashboard', 'ダッシュボード'], ['#/cases', '案件一覧'], ['#/schedule', '工程表']],
    営業: [['#/new', '新規受付'], ['#/customers', '顧客台帳'], ['#/details', '納品明細'], ['#/prices', '単価表'], ['#/templates', '明細の書式']],
    制作: [['#/due-check', '納期確認'], ['#/production', '製造実績の入力']],
    経理: [['#/approvals', '値引き承認'], ['#/billing', '請求・入金（確認中）']],
    出荷: [['#/shipping', '出荷登録']],
    顧客: [['#/portal', 'マイページ'], ['#/portal/new', '見積を依頼する'], ['#/portal/history', '取引の履歴']],
  };
  ui.renderNav = () => {
    const u = S.role(); const cur = '#' + (location.hash.slice(1).split('?')[0] || '/');
    const link = ([href, label]) => {
      const badge = navBadge(href);
      return `<a href="${href}" class="${cur === href || (href !== '#/portal' && cur.startsWith(href + '/')) ? 'active' : ''}">${label}${badge ? `<span class="nav-count">${badge}</span>` : ''}</a>`;
    };
    let html = '';
    if (u.dept === '顧客') {
      html = `<div class="nav-group"><div class="nav-title">${esc(S.customer(u.customerCode).name)} 様</div>${NAV.顧客.map(link).join('')}</div>`;
    } else {
      html = `<div class="nav-group"><div class="nav-title">全体</div>${NAV.common.map(link).join('')}</div>`;
      const depts = u.dept === '管理' ? PL.C.DEPTS : [u.dept];
      depts.forEach(d => { html += `<div class="nav-group"><div class="nav-title">${ui.deptTag(d)}</div>${NAV[d].map(link).join('')}</div>`; });
      if (u.dept === '管理') html += `<div class="nav-group"><div class="nav-title">顧客向けページ</div><a href="#" data-portal-hint>顧客でログインして確認</a></div>`;
    }
    const nav = ui.$('#sidenav'); nav.innerHTML = html;
    const hint = ui.$('[data-portal-hint]', nav);
    if (hint) hint.addEventListener('click', e => { e.preventDefault(); ui.toast('右上の「ログイン中」で顧客（青葉出版 山本様など）を選んでください', 'info'); });
  };
  function navBadge(href) {
    const cs = S.state.cases;
    const n = {
      '#/due-check': cs.filter(c => c.status === '納期確認中').length,
      '#/approvals': cs.filter(c => c.status === '承認待ち').length,
      '#/production': cs.filter(c => ['受注済', '製造中'].includes(c.status) || (c.status === '分納中' && S.totals(c).good < c.qty)).length,
      '#/shipping': cs.filter(c => ['出荷待ち', '分納中'].includes(c.status) && S.totals(c).shippable > 0).length,
      '#/details': cs.reduce((a, c) => a + c.shipments.filter(s => !s.detailSent).length, 0),
    }[href];
    return n || '';
  }

  /* ---------- ルーター ---------- */
  const routes = [];
  ui.route = (pattern, view) => {
    const keys = []; const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ re, keys, view });
  };
  ui.render = () => {
    const u = S.role();
    let path = location.hash.slice(1) || '/';
    const [p, qs] = path.split('?');
    path = p;
    if (path === '/') { location.replace(u.dept === '顧客' ? '#/portal' : '#/dashboard'); return; }
    // 顧客は顧客向けページと帳票（自社の分）だけ
    if (u.dept === '顧客' && !path.startsWith('/portal') && !path.startsWith('/doc/')) { location.replace('#/portal'); return; }
    if (u.dept !== '顧客' && path.startsWith('/portal')) { location.replace('#/dashboard'); return; }
    ui.renderNav();
    const root = ui.$('#view');
    document.body.classList.toggle('doc-mode', path.startsWith('/doc/'));
    for (const r of routes) {
      const m = path.match(r.re);
      if (m) {
        const params = {}; r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        params.query = Object.fromEntries(new URLSearchParams(qs || ''));
        root.innerHTML = ''; window.scrollTo(0, 0);
        r.view(root, params);
        return;
      }
    }
    root.innerHTML = `<div class="page-head"><h1>ページが見つかりません</h1></div><p><a href="#/">トップへ戻る</a></p>`;
  };
})(window.PL);
