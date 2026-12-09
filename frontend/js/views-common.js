/* PrintLink — 社内共通の画面：ダッシュボード／案件一覧／工程表／顧客台帳／単価表／明細の書式／新規受付 */
(function (PL) {
  'use strict';
  const { esc, yen, num, fmtDate, today, addDays, diffDays } = PL.h;
  const S = PL.store, A = PL.actions, ui = PL.ui, V = PL.views;

  const caseRow = (c, { owner = true } = {}) => {
    const t = S.totals(c); const cu = S.customer(c.customerCode);
    return `<tr data-href="#/case/${esc(c.id)}">
      <td>${ui.caseLink(c)}</td><td>${esc(cu.name)}</td><td>${esc(c.productName)}</td><td class="num">${num(c.qty)}</td>
      <td>${ui.badge(c.status)}${c.quote && c.quote.expired && c.status === '見積送付済' ? ' <span class="badge s-lost">期限切れ</span>' : ''}</td>
      <td>${ui.dueTag(S.dueDate(c), S.isOpen(c))}</td>
      ${owner ? `<td>${S.isOpen(c) ? `${ui.deptTag(S.nextOwner(c))} <span class="small">${esc(S.nextAction(c))}</span>` : '<span class="muted">—</span>'}</td>` : ''}
      <td>${['製造中', '分納中', '出荷待ち'].includes(c.status) ? ui.progress(t.shipped || t.good, c.qty, `良品 ${t.good} / 出荷 ${t.shipped}`) : ''}</td></tr>`;
  };
  const bindRows = root => ui.$$('tr[data-href]', root).forEach(tr => tr.addEventListener('click', e => { if (e.target.closest('a,button,input,select')) return; ui.go(tr.dataset.href); }));
  V.bindRows = bindRows; V.caseRow = caseRow;
  const caseTable = (list, opts) => list.length ? `<table class="tbl hover"><thead><tr><th>案件番号</th><th>顧客</th><th>商品名</th><th class="num">部数</th><th>状況</th><th>納期</th>${opts && opts.owner === false ? '' : '<th>次の対応</th>'}<th></th></tr></thead><tbody>${list.map(c => caseRow(c, opts)).join('')}</tbody></table>` : ui.empty('該当する案件はありません');
  V.caseTable = caseTable;

  /* ================= ダッシュボード ================= */
  V.dashboard = root => {
    const u = S.role(); const cs = S.state.cases; const open = cs.filter(S.isOpen);
    const myDept = u.dept === '管理' ? null : u.dept;
    const mine = open.filter(c => myDept ? S.nextOwner(c) === myDept : S.nextOwner(c) && S.nextOwner(c) !== '顧客')
      .sort((a, b) => (S.dueDate(a) || '9') < (S.dueDate(b) || '9') ? -1 : 1);
    const soon = open.filter(c => ['受注済', '製造中', '出荷待ち', '分納中'].includes(c.status) && S.dueDate(c) && diffDays(today(), S.dueDate(c)) <= 3);
    const kpi = [
      ['進行中の案件', open.filter(c => c.status !== '見積送付済').length, '#/cases?f=open'],
      ['納期3日以内・超過', soon.length, '#/cases?f=soon'],
      ['納期確認待ち', cs.filter(c => c.status === '納期確認中').length, '#/due-check'],
      ['承認待ち', cs.filter(c => c.status === '承認待ち').length, '#/approvals'],
      ['顧客の発注待ち', cs.filter(c => c.status === '見積送付済').length, '#/cases?status=見積送付済'],
      ['分納中', cs.filter(c => c.status === '分納中').length, '#/cases?status=分納中'],
    ];
    const pipeline = PL.C.STAGES.map(s => ({ name: s.name, n: cs.filter(c => s.statuses.includes(c.status) && (s.name !== '納品' || c.status === '完了')).length }));
    const maxP = Math.max(1, ...pipeline.map(p => p.n));
    root.innerHTML = `
      <div class="page-head"><div><h1>ダッシュボード</h1><div class="sub">${fmtDate(today())} 時点 ・ ${esc(u.name)}（${esc(u.dept)}）</div></div>
      ${S.can('営業') ? '<a class="btn primary" href="#/new">＋ 新規受付</a>' : ''}</div>
      <div class="kpis">${kpi.map(([l, v, href]) => `<a class="kpi" href="${href}"><div class="kpi-v">${v}</div><div class="kpi-l">${l}</div></a>`).join('')}</div>
      <div class="grid-2 dash">
        <section class="card"><h2>${myDept ? `${ui.deptTag(myDept)} の対応待ち` : '各部署の対応待ち'} <span class="count">${mine.length}件</span></h2>
          ${caseTable(mine)}</section>
        <section class="card"><h2>段階ごとの案件数</h2>
          <div class="pipeline">${pipeline.map(p => `<div class="pipe-row"><span>${p.name}</span><div class="pipe-bar"><div style="width:${p.n / maxP * 100}%"></div></div><b>${p.n}</b></div>`).join('')}</div>
          <h2 class="mt">納期が近い案件（受注後）</h2>
          ${soon.length ? `<ul class="plain">${soon.map(c => `<li>${ui.dueTag(S.dueDate(c))} ${ui.caseLink(c)} ${esc(c.productName)} ${ui.badge(c.status)}</li>`).join('')}</ul>` : ui.empty('3日以内に納期を迎える案件はありません')}
          <h2 class="mt">最近の動き</h2>
          <ul class="activity">${cs.flatMap(c => c.log.map(l => ({ ...l, c }))).sort((a, b) => a.at < b.at ? 1 : -1).slice(0, 8)
            .map(l => `<li><span class="muted mono">${esc(l.at.slice(5))}</span> ${ui.caseLink(l.c)} ${esc(l.text)} <span class="muted">— ${esc(l.by)}</span></li>`).join('')}</ul>
        </section>
      </div>`;
    bindRows(root);
  };

  /* ================= 案件一覧 ================= */
  V.cases = (root, { query }) => {
    const draw = () => {
      const f = ui.formData(ui.$('#case-filter', root));
      let list = S.state.cases.slice();
      if (f.status === 'open') list = list.filter(c => S.isOpen(c));
      else if (f.status) list = list.filter(c => c.status === f.status);
      if (f.customer) list = list.filter(c => c.customerCode === f.customer);
      if (f.owner) list = list.filter(c => S.isOpen(c) && S.nextOwner(c) === f.owner);
      if (f.q) { const q = f.q.toLowerCase(); list = list.filter(c => [c.id, c.receiptNo, c.quoteNo, c.orderNo, c.productName, S.customer(c.customerCode).name].join(' ').toLowerCase().includes(q)); }
      if (query.f === 'soon' && f.status === 'open') list = list.filter(c => ['受注済', '製造中', '出荷待ち', '分納中'].includes(c.status) && diffDays(today(), S.dueDate(c)) <= 3);
      list.sort((a, b) => a.id < b.id ? 1 : -1);
      ui.$('#case-list', root).innerHTML = `<div class="muted small">${list.length}件</div>` + caseTable(list);
      bindRows(root);
    };
    root.innerHTML = `
      <div class="page-head"><div><h1>案件一覧</h1><div class="sub">受付〜納品までを1つの案件番号で管理しています。受付番号・見積番号・受注番号でも検索できます。</div></div>
      ${S.can('営業') ? '<a class="btn primary" href="#/new">＋ 新規受付</a>' : ''}</div>
      <form id="case-filter" class="filters card">
        <input name="q" placeholder="番号・商品名・顧客名で検索" value="${esc(query.q || '')}">
        <select name="status"><option value="">すべての状況</option><option value="open" ${query.f ? 'selected' : ''}>進行中（完了・失注を除く）</option>
          ${PL.C.STATUSES.map(s => `<option ${query.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
        <select name="customer"><option value="">すべての顧客</option>${S.state.customers.map(c => `<option value="${c.code}" ${query.customer === c.code ? 'selected' : ''}>${esc(c.code)} ${esc(c.name)}</option>`).join('')}</select>
        <select name="owner"><option value="">次の対応：すべて</option>${[...PL.C.DEPTS, '顧客'].map(d => `<option ${query.owner === d ? 'selected' : ''}>${d}</option>`).join('')}</select>
      </form>
      <section class="card" id="case-list"></section>`;
    ui.$$('#case-filter input, #case-filter select', root).forEach(el => el.addEventListener('input', draw));
    ui.$('#case-filter', root).addEventListener('submit', e => e.preventDefault());
    draw();
  };

  /* ================= 工程表 ================= */
  V.schedule = (root, { query }) => {
    const start = query.from || addDays(today(), -2);
    const DAYS = 21;
    const days = S.daysBetween(start, addDays(start, DAYS - 1));
    const res = S.state.reservations.filter(r => r.state !== '解放' && r.end >= start && r.start <= days[days.length - 1]);
    const rows = S.state.equipment.map(eq => {
      const mine = res.filter(r => r.equipId === eq.id).sort((a, b) => a.start < b.start ? -1 : 1);
      // 外注など枠が複数ある設備は段を分けて描く
      const lanes = [];
      mine.forEach(r => { let lane = lanes.find(l => l[l.length - 1].end < r.start); if (!lane) { lane = []; lanes.push(lane); } lane.push(r); });
      if (!lanes.length) lanes.push([]);
      return lanes.map((lane, li) => `<tr>${li === 0 ? `<th rowspan="${lanes.length}" class="eq">${esc(eq.name)}<small>${esc(eq.kind)}${eq.capacity > 1 ? `・同時${eq.capacity}件` : ''}</small></th>` : ''}
        ${(() => {
          let html = ''; let i = 0;
          while (i < days.length) {
            const d = days[i]; const r = lane.find(x => (x.start <= d && x.end >= d));
            if (r) {
              const endIdx = Math.min(days.length - 1, days.indexOf(r.end) === -1 ? days.length - 1 : days.indexOf(r.end));
              const span = endIdx - i + 1; const c = S.getCase(r.caseId);
              html += `<td colspan="${span}" class="slot"><a href="#/case/${esc(r.caseId)}" class="chip ${r.state === '仮押さえ' ? 'tent' : 'fixed'} ${r.note ? 'extra' : ''}" title="${esc(r.caseId)} ${esc(c ? c.productName : '')}（${r.state}${r.note ? '・' + r.note : ''}） ${fmtDate(r.start)}〜${fmtDate(r.end)}">
                <b>${esc(r.caseId)}</b> ${esc(c ? S.customer(c.customerCode).name : '')}${r.note ? ` <em>${esc(r.note)}</em>` : ''}</a></td>`;
              i += span;
            } else { html += `<td class="${d === today() ? 'today' : ''} ${PL.h.isWeekend(d) ? 'we' : ''}"></td>`; i++; }
          }
          return html;
        })()}</tr>`).join('');
    }).join('');
    const tentative = S.state.reservations.filter(r => r.state === '仮押さえ');
    const tentCases = [...new Set(tentative.map(r => r.caseId))].map(S.getCase).filter(Boolean);
    root.innerHTML = `
      <div class="page-head"><div><h1>工程表</h1><div class="sub">見積の時点で設備の枠を<b>仮押さえ</b>し、受注で<b>確定</b>、失注・有効期限切れで<b>解放</b>します。</div></div>
        <div class="btn-row"><a class="btn ghost" href="#/schedule?from=${addDays(start, -7)}">← 前の週</a><a class="btn ghost" href="#/schedule">今日</a><a class="btn ghost" href="#/schedule?from=${addDays(start, 7)}">次の週 →</a></div></div>
      <div class="legend"><span class="chip fixed">確定</span><span class="chip tent">仮押さえ</span><span class="chip fixed extra">刷り直し・分納の残数</span></div>
      <div class="card scroll-x"><table class="gantt"><thead><tr><th class="eq">設備</th>${days.map(d => `<th class="${d === today() ? 'today' : ''} ${PL.h.isWeekend(d) ? 'we' : ''}">${fmtDate(d).replace('(', '<br>(')}</th>`).join('')}</tr></thead>
      <tbody>${rows}</tbody></table></div>
      <section class="card"><h2>仮押さえ中の案件 <span class="count">${tentCases.length}件</span></h2>
        ${tentCases.length ? `<table class="tbl hover"><thead><tr><th>案件</th><th>顧客</th><th>商品名</th><th>状況</th><th>回答納期</th><th>見積の有効期限</th></tr></thead><tbody>
        ${tentCases.map(c => `<tr data-href="#/case/${c.id}"><td>${ui.caseLink(c)}</td><td>${esc(S.customer(c.customerCode).name)}</td><td>${esc(c.productName)}</td><td>${ui.badge(c.status)}</td><td>${fmtDate(c.answeredDue)}</td>
          <td>${c.quote && c.quote.validUntil ? ui.dueTag(c.quote.validUntil) : '<span class="muted">見積未送付</span>'}</td></tr>`).join('')}</tbody></table>` : ui.empty('仮押さえ中の枠はありません')}
        <p class="small muted">有効期限を過ぎた見積の仮押さえは、画面を開いた時点で自動的に解放されます。</p></section>`;
    bindRows(root);
  };

  /* ================= 新規受付 ================= */
  V.caseForm = (c, { portal = false } = {}) => {
    const v = c || {};
    const papers = S.state.priceItems.filter(p => p.category === '用紙').map(p => `${p.name} ${p.spec.split(' ')[0]}`);
    return `
      ${portal ? '' : `<div class="form-grid">
        <label class="field"><span>顧客 <i>必須</i></span><select name="customerCode" required>
          <option value="">選択してください</option>${S.state.customers.map(cu => `<option value="${cu.code}" ${v.customerCode === cu.code ? 'selected' : ''}>${cu.code} ${esc(cu.name)}</option>`).join('')}
          <option value="__new">＋ 新しい顧客を登録</option></select></label>
        <label class="field"><span>営業担当</span><select name="salesRep">${S.state.users.filter(u => u.dept === '営業').map(u => `<option ${v.salesRep === u.name || (!v.salesRep && S.role().name === u.name) ? 'selected' : ''}>${u.name}</option>`).join('')}</select></label>
      </div>
      <div class="new-cust hidden form-grid">
        <label class="field"><span>顧客名 <i>必須</i></span><input name="nc_name"></label>
        <label class="field"><span>ご担当者</span><input name="nc_contact"></label>
        <label class="field"><span>メール</span><input name="nc_email" type="email"></label>
        <label class="field"><span>電話</span><input name="nc_tel"></label>
      </div>`}
      <div class="form-grid">
        <label class="field span2"><span>商品名 <i>必須</i></span><input name="productName" required value="${esc(v.productName)}" placeholder="例：会社案内パンフレット"></label>
        <label class="field"><span>部数 <i>必須</i></span><input name="qty" type="number" min="1" required value="${esc(v.qty)}"></label>
        <label class="field"><span>希望納期</span><input name="desiredDue" type="date" min="${today()}" value="${esc(v.desiredDue)}"></label>
        <label class="field"><span>用紙</span><input name="paper" list="paper-list" value="${esc(v.paper)}"><datalist id="paper-list">${papers.map(p => `<option>${esc(p)}</option>`).join('')}</datalist></label>
        <label class="field"><span>仕上がりサイズ</span><input name="size" value="${esc(v.size)}" placeholder="例：A4（16ページ）"></label>
        <label class="field"><span>印刷仕様</span><input name="printSpec" list="spec-list" value="${esc(v.printSpec)}"><datalist id="spec-list">
          <option>オフセット 4色/両面</option><option>オフセット 4色/片面</option><option>オフセット 1色/片面</option><option>デジタル カラー/片面</option><option>デジタル カラー/両面</option></datalist></label>
        <label class="field"><span>加工・外注</span><input name="finishing" value="${esc(v.finishing)}" placeholder="例：中綴じ製本・断裁、PP加工"></label>
        <label class="field span2"><span>納品先</span><input name="deliveryTo" value="${esc(v.deliveryTo)}"></label>
        ${portal ? `<label class="field"><span>入稿データ名（決まっていれば）</span><input name="dataFile" value="${esc(v.dataFile)}"></label>` : ''}
        <label class="field span2"><span>備考</span><textarea name="notes" rows="2">${esc(v.notes)}</textarea></label>
      </div>`;
  };

  V.newCase = (root, { query }) => {
    if (!S.can('営業')) { root.innerHTML = `<div class="page-head"><h1>新規受付</h1></div>${ui.denied('営業')}`; return; }
    const src = query.copy ? S.getCase(query.copy) : null;
    const init = src ? Object.assign({}, src, { desiredDue: '', notes: '' }) : (query.customer ? { customerCode: query.customer } : {});
    root.innerHTML = `
      <div class="page-head"><div><h1>新規受付</h1><div class="sub">ここで1回入力した内容が、見積書・作業指示書・出荷・納品明細まで引き継がれます。</div></div></div>
      ${src ? `<div class="notice info">${ui.caseLink(src)}「${esc(src.productName)}」の内容を写しています。見積明細も写し、単価は現在の単価表で引き直します。</div>` : ''}
      <form class="card" id="new-form">${V.caseForm(init)}
        <div class="form-actions"><label class="check"><input type="checkbox" name="askDue" checked> 登録と同時に制作へ納期確認を依頼する</label>
        <a class="btn ghost" href="#/cases">キャンセル</a><button class="btn primary">受付を登録</button></div></form>`;
    const form = ui.$('#new-form', root);
    const sel = ui.$('[name=customerCode]', form);
    sel.addEventListener('change', () => {
      ui.$('.new-cust', form).classList.toggle('hidden', sel.value !== '__new');
      const cu = S.customer(sel.value); const dt = ui.$('[name=deliveryTo]', form);
      if (sel.value && sel.value !== '__new' && !dt.value) dt.value = cu.name;
    });
    form.addEventListener('submit', e => {
      e.preventDefault();
      const d = ui.formData(form);
      if (d.customerCode === '__new') {
        if (!d.nc_name) { ui.toast('顧客名を入力してください', 'err'); ui.$('[name=nc_name]', form).focus(); return; }
        d.customerCode = A.createCustomer({ name: d.nc_name, contact: d.nc_contact, email: d.nc_email, tel: d.nc_tel });
        if (!d.deliveryTo) d.deliveryTo = d.nc_name;
      }
      if (d.desiredDue && d.desiredDue < today()) { ui.toast('希望納期が過去の日付です', 'err'); return; }
      const c = A.createCase(d, { copiedFrom: src ? src.id : '', quoteLines: src && src.quote ? src.quote.lines : null });
      if (d.askDue) A.requestDueCheck(c);
      ui.toast(`${c.id} を登録しました`);
      ui.go('#/case/' + c.id);
    });
  };

  /* ================= 顧客台帳 ================= */
  V.customers = root => {
    const rows = S.state.customers.map(cu => {
      const cs = S.casesOf(cu.code);
      const orders = cs.filter(c => c.orderNo);
      const sales = orders.reduce((a, c) => a + (c.quote ? S.calcQuote(c.quote).net : 0), 0);
      const last = cs.map(c => c.receivedAt).sort().pop();
      return `<tr data-href="#/customer/${cu.code}"><td class="mono">${cu.code}</td><td><b>${esc(cu.name)}</b><div class="small muted">${esc(cu.contact)}</div></td>
        <td class="num">${cs.length}</td><td class="num">${orders.length}</td><td class="num">${yen(sales)}</td><td class="num">${cs.filter(S.isOpen).length}</td><td>${fmtDate(last)}</td>
        <td>${S.state.templates[cu.code] ? '<span class="badge s-sent">指定書式</span>' : '<span class="muted small">標準</span>'}</td></tr>`;
    }).join('');
    root.innerHTML = `
      <div class="page-head"><div><h1>顧客台帳</h1><div class="sub">顧客コードで管理し、依頼・見積・受注・納品・分納の履歴をまとめて確認できます。</div></div>
      ${S.can('営業') ? '<button class="btn primary" id="add-cust">＋ 顧客を登録</button>' : ''}</div>
      <section class="card"><table class="tbl hover"><thead><tr><th>コード</th><th>顧客名</th><th class="num">依頼</th><th class="num">受注</th><th class="num">受注金額（税抜）</th><th class="num">進行中</th><th>最終依頼日</th><th>納品明細</th></tr></thead>
      <tbody>${rows}</tbody></table></section>`;
    bindRows(root);
    const add = ui.$('#add-cust', root);
    if (add) add.addEventListener('click', () => customerModal(null));
  };
  function customerModal(cu) {
    const v = cu || {};
    ui.modal(cu ? '顧客情報の編集' : '顧客の登録', `<form class="form-grid" id="cust-form">
      <label class="field span2"><span>顧客名 <i>必須</i></span><input name="name" required value="${esc(v.name)}"></label>
      <label class="field"><span>ご担当者</span><input name="contact" value="${esc(v.contact)}"></label>
      <label class="field"><span>電話</span><input name="tel" value="${esc(v.tel)}"></label>
      <label class="field span2"><span>メール</span><input name="email" type="email" value="${esc(v.email)}"></label>
      <label class="field span2"><span>住所</span><input name="address" value="${esc(v.address)}"></label>
      <label class="field span2"><span>メモ</span><textarea name="note" rows="2">${esc(v.note)}</textarea></label>
      <div class="modal-actions span2"><button type="button" class="btn ghost" data-close>キャンセル</button><button class="btn primary">保存</button></div></form>`,
    (m, close) => ui.$('#cust-form', m).addEventListener('submit', e => {
      e.preventDefault(); const d = ui.formData(e.target);
      if (cu) { A.updateCustomer(cu.code, d); ui.toast('保存しました'); close(); ui.render(); }
      else { const code = A.createCustomer(d); A.updateCustomer(code, { note: d.note }); ui.toast(`${code} を登録しました`); close(); ui.go('#/customer/' + code); }
    }));
  }

  V.customer = (root, { code }) => {
    const cu = S.state.customers.find(c => c.code === code);
    if (!cu) { root.innerHTML = ui.empty('顧客が見つかりません'); return; }
    const cs = S.casesOf(code).sort((a, b) => a.receivedAt < b.receivedAt ? 1 : -1);
    const ships = cs.flatMap(c => c.shipments.map(s => ({ ...s, c }))).sort((a, b) => a.date < b.date ? 1 : -1);
    root.innerHTML = `
      <div class="page-head"><div><div class="crumb"><a href="#/customers">顧客台帳</a> / ${esc(code)}</div><h1>${esc(cu.name)}</h1>
        <div class="sub">${esc(cu.contact)} ・ ${esc(cu.tel)} ・ ${esc(cu.email)}<br>${esc(cu.address)}</div></div>
        <div class="btn-row">${S.can('営業') ? `<button class="btn ghost" id="edit-cust">編集</button><a class="btn ghost" href="#/templates?c=${code}">納品明細の書式</a><a class="btn primary" href="#/new?customer=${code}">＋ この顧客で受付</a>` : ''}</div></div>
      ${cu.note ? `<div class="notice info">${esc(cu.note)}</div>` : ''}
      <section class="card"><h2>依頼・取引の履歴 <span class="count">${cs.length}件</span></h2>
        ${cs.length ? `<table class="tbl hover"><thead><tr><th>受付日</th><th>案件</th><th>商品名</th><th>仕様</th><th class="num">部数</th><th class="num">金額（税抜）</th><th>状況</th><th></th></tr></thead><tbody>
        ${cs.map(c => `<tr data-href="#/case/${c.id}"><td>${fmtDate(c.receivedAt)}</td><td>${ui.caseLink(c)}<div class="small muted mono">${[c.quoteNo, c.orderNo].filter(Boolean).join(' / ')}</div></td>
          <td>${esc(c.productName)}${c.copiedFrom ? `<div class="small muted">${esc(c.copiedFrom)} から再注文</div>` : ''}</td><td class="small">${esc([c.size, c.paper, c.printSpec, c.finishing].filter(Boolean).join(' / '))}</td>
          <td class="num">${num(c.qty)}</td><td class="num">${c.quote ? yen(S.calcQuote(c.quote).net) : '—'}</td><td>${ui.badge(c.status)}</td>
          <td>${S.can('営業') ? `<a class="btn ghost small" href="#/new?copy=${c.id}" title="この案件の仕様と明細を写して新しい受付を作ります">写して再見積</a>` : ''}</td></tr>`).join('')}</tbody></table>` : ui.empty('まだ依頼はありません')}</section>
      <section class="card"><h2>納品の履歴（分納を含む）</h2>
        ${ships.length ? `<table class="tbl"><thead><tr><th>出荷日</th><th>出荷番号</th><th>案件</th><th>商品名</th><th class="num">納品数</th><th>配送</th><th>明細</th></tr></thead><tbody>
        ${ships.map(s => `<tr><td>${fmtDate(s.date)}</td><td class="mono">${s.shipNo}</td><td>${ui.caseLink(s.c)}</td><td>${esc(s.c.productName)}</td><td class="num">${num(s.qty)}</td><td class="small">${esc(s.carrier)} ${esc(s.tracking)}</td>
          <td>${s.detailSent ? '<span class="badge s-done">送付済</span>' : '<span class="badge s-approve">未送付</span>'}</td></tr>`).join('')}</tbody></table>` : ui.empty('納品の履歴はありません')}</section>`;
    bindRows(root);
    const ed = ui.$('#edit-cust', root); if (ed) ed.addEventListener('click', () => customerModal(cu));
  };

  /* ================= 単価表 ================= */
  V.prices = root => {
    const editable = S.can('営業');
    root.innerHTML = `
      <div class="page-head"><div><h1>単価表</h1><div class="sub">見積の明細はここから選び、金額を自動で計算します。単価を変えても、送付済みの見積の金額は変わりません。</div></div>
      ${editable ? '<button class="btn primary" id="add-price">＋ 品目を追加</button>' : ''}</div>
      <section class="card"><table class="tbl"><thead><tr><th>品目コード</th><th>区分</th><th>品目名</th><th>仕様</th><th>単位</th><th class="num">単価（税抜）</th><th>適用開始日</th><th>備考</th>${editable ? '<th></th>' : ''}</tr></thead><tbody>
      ${S.state.priceItems.map((p, i) => `<tr><td class="mono">${esc(p.code)}</td><td>${esc(p.category)}</td><td>${esc(p.name)}</td><td>${esc(p.spec)}</td><td>${esc(p.unit)}</td>
        <td class="num">${yen(p.unitPrice)}</td><td>${fmtDate(p.startDate)}</td><td class="small">${esc(p.note)}</td>${editable ? `<td><button class="btn ghost small" data-edit="${i}">編集</button></td>` : ''}</tr>`).join('')}
      </tbody></table></section>`;
    const open = i => {
      const p = i == null ? { code: '', category: '用紙', name: '', spec: '', unit: '', unitPrice: 0, startDate: today(), note: '' } : S.state.priceItems[i];
      ui.modal(i == null ? '品目の追加' : '品目の編集', `<form class="form-grid" id="pf">
        <label class="field"><span>品目コード</span><input name="code" required value="${esc(p.code)}" ${i != null ? 'readonly' : ''}></label>
        <label class="field"><span>区分</span><select name="category">${['用紙', '製版', '印刷', '加工', '外注', 'その他'].map(k => `<option ${p.category === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
        <label class="field"><span>品目名</span><input name="name" required value="${esc(p.name)}"></label>
        <label class="field"><span>仕様</span><input name="spec" value="${esc(p.spec)}"></label>
        <label class="field"><span>単位</span><input name="unit" required value="${esc(p.unit)}"></label>
        <label class="field"><span>単価（税抜）</span><input name="unitPrice" type="number" min="0" required value="${p.unitPrice}"></label>
        <label class="field"><span>適用開始日</span><input name="startDate" type="date" value="${esc(p.startDate)}"></label>
        <label class="field"><span>備考</span><input name="note" value="${esc(p.note)}"></label>
        <div class="modal-actions span2"><button type="button" class="btn ghost" data-close>キャンセル</button><button class="btn primary">保存</button></div></form>`,
      (m, close) => ui.$('#pf', m).addEventListener('submit', e => {
        e.preventDefault(); const d = ui.formData(e.target); d.unitPrice = Number(d.unitPrice);
        if (i == null) { if (S.priceItem(d.code)) { ui.toast('同じ品目コードがあります', 'err'); return; } S.state.priceItems.push(d); }
        else Object.assign(S.state.priceItems[i], d);
        S.save(); close(); ui.toast('保存しました'); ui.render();
      }));
    };
    ui.$$('[data-edit]', root).forEach(b => b.addEventListener('click', () => open(Number(b.dataset.edit))));
    const add = ui.$('#add-price', root); if (add) add.addEventListener('click', () => open(null));
  };

  /* ================= 納品明細の書式（顧客ごとの列の並び） ================= */
  V.templates = (root, { query }) => {
    const code = query.c || S.state.customers[0].code;
    const cu = S.customer(code);
    const custom = !!S.state.templates[code];
    const cols = (S.state.templates[code] || PL.C.DEFAULT_TEMPLATE).map(x => ({ ...x }));
    const editable = S.can('営業');
    const draw = () => {
      const unused = Object.keys(PL.C.DETAIL_FIELDS).filter(k => !cols.some(c => c.key === k));
      ui.$('#tpl-body', root).innerHTML = `
        <table class="tbl compact"><thead><tr><th>列</th><th>システムの項目</th><th>顧客の書式での見出し</th><th></th></tr></thead><tbody>
        ${cols.map((c, i) => `<tr><td>${String.fromCharCode(65 + i)}</td><td>${esc(PL.C.DETAIL_FIELDS[c.key])}</td>
          <td><input data-label="${i}" value="${esc(c.label)}" ${editable ? '' : 'disabled'}></td>
          <td class="nowrap">${editable ? `<button class="icon-btn" data-up="${i}" title="左へ">↑</button><button class="icon-btn" data-down="${i}" title="右へ">↓</button><button class="icon-btn" data-rm="${i}" title="外す">×</button>` : ''}</td></tr>`).join('')}
        </tbody></table>
        ${editable && unused.length ? `<div class="btn-row mt"><select id="add-col">${unused.map(k => `<option value="${k}">${esc(PL.C.DETAIL_FIELDS[k])}</option>`).join('')}</select><button class="btn ghost small" id="add-col-btn">＋ 列を追加</button></div>` : ''}
        <h3 class="mt">出力イメージ</h3>
        <div class="scroll-x"><table class="tbl xl"><thead><tr>${cols.map((c, i) => `<th><small>${String.fromCharCode(65 + i)}</small><br>${esc(c.label)}</th>`).join('')}</tr></thead>
        <tbody><tr>${cols.map(c => `<td>${esc(sample[c.key])}</td>`).join('')}</tr></tbody></table></div>`;
      ui.$$('[data-label]', root).forEach(el => el.addEventListener('input', () => { cols[el.dataset.label].label = el.value; }));
      ui.$$('[data-up]', root).forEach(b => b.addEventListener('click', () => { const i = +b.dataset.up; if (i > 0) { [cols[i - 1], cols[i]] = [cols[i], cols[i - 1]]; draw(); } }));
      ui.$$('[data-down]', root).forEach(b => b.addEventListener('click', () => { const i = +b.dataset.down; if (i < cols.length - 1) { [cols[i + 1], cols[i]] = [cols[i], cols[i + 1]]; draw(); } }));
      ui.$$('[data-rm]', root).forEach(b => b.addEventListener('click', () => { cols.splice(+b.dataset.rm, 1); draw(); }));
      const ab = ui.$('#add-col-btn', root);
      if (ab) ab.addEventListener('click', () => { const k = ui.$('#add-col', root).value; cols.push({ key: k, label: PL.C.DETAIL_FIELDS[k] }); draw(); });
    };
    const sample = { customerName: cu.name, orderNo: 'J-0004', shipNo: 'S-0003', productName: '月刊あおば vol.12', spec: 'B5 / 上質紙 70kg', orderQty: '5,000', thisQty: '3,000', prevTotal: '0', remaining: '2,000', deliveryDate: fmtDate(today()), nextDate: fmtDate(addDays(today(), 5)), carrier: '路線便', tracking: '1234-5678', note: '分納（第1回）' };
    root.innerHTML = `
      <div class="page-head"><div><h1>納品明細の書式</h1><div class="sub">顧客ごとに列の並びと見出しを登録しておくと、出荷のたびに指定どおりの明細を自動で作ります。</div></div></div>
      <section class="card"><div class="btn-row"><label class="field inline"><span>顧客</span><select id="tpl-cust">${S.state.customers.map(c => `<option value="${c.code}" ${c.code === code ? 'selected' : ''}>${c.code} ${esc(c.name)}</option>`).join('')}</select></label>
        ${custom ? '<span class="badge s-sent">指定書式を登録済み</span>' : '<span class="badge">標準書式（納品明細.xlsx）を使用中</span>'}</div>
        <div id="tpl-body"></div>
        ${editable ? `<div class="form-actions">${custom ? '<button class="btn ghost" id="tpl-reset">標準書式に戻す</button>' : ''}<button class="btn primary" id="tpl-save">この顧客の書式として保存</button></div>` : ''}</section>`;
    ui.$('#tpl-cust', root).addEventListener('change', e => ui.go('#/templates?c=' + e.target.value));
    draw();
    const sv = ui.$('#tpl-save', root);
    if (sv) sv.addEventListener('click', () => { if (!cols.length) { ui.toast('列が1つもありません', 'err'); return; } S.state.templates[code] = cols.map(c => ({ key: c.key, label: c.label || PL.C.DETAIL_FIELDS[c.key] })); S.save(); ui.toast('保存しました'); ui.render(); });
    const rs = ui.$('#tpl-reset', root);
    if (rs) rs.addEventListener('click', () => { delete S.state.templates[code]; S.save(); ui.toast('標準書式に戻しました'); ui.render(); });
  };
})(window.PL);
