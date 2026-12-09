/* PrintLink — 部署ごとの作業画面：納期確認（制作）／製造実績（制作）／値引き承認（経理）／請求（経理・確認中）／出荷（出荷）／納品明細（営業） */
(function (PL) {
  'use strict';
  const { esc, yen, num, fmtDate, today } = PL.h;
  const S = PL.store, A = PL.actions, ui = PL.ui, V = PL.views;

  /* ================= 制作：納期確認の依頼一覧 ================= */
  V.dueCheck = root => {
    const list = S.state.cases.filter(c => c.status === '納期確認中');
    root.innerHTML = `<div class="page-head"><div><h1>納期確認</h1><div class="sub">営業からの納期確認の依頼です。案件を開くと、工程表の空きから回答できる納期を自動で探します。</div></div></div>
      <section class="card">${list.length ? `<table class="tbl hover"><thead><tr><th>案件</th><th>顧客</th><th>商品名</th><th class="num">部数</th><th>仕様</th><th>希望納期</th><th>依頼</th></tr></thead><tbody>
      ${list.map(c => `<tr data-href="#/case/${c.id}"><td>${ui.caseLink(c)}</td><td>${esc(S.customer(c.customerCode).name)}</td><td>${esc(c.productName)}</td><td class="num">${num(c.qty)}</td>
        <td class="small">${esc([c.size, c.paper, c.printSpec, c.finishing].filter(Boolean).join(' / '))}</td><td>${ui.dueTag(c.desiredDue)}</td><td class="small">${esc(c.salesRep)}</td></tr>`).join('')}
      </tbody></table>` : ui.empty('納期確認の依頼はありません')}</section>`;
    V.bindRows(root);
  };

  /* ================= 制作：製造実績の入力（タブレット向け） ================= */
  V.production = root => {
    const list = S.state.cases.filter(c => ['受注済', '製造中'].includes(c.status) || (c.status === '分納中' && S.totals(c).good < c.qty))
      .sort((a, b) => (S.dueDate(a) || '') < (S.dueDate(b) || '') ? -1 : 1);
    root.innerHTML = `<div class="page-head"><div><h1>製造実績の入力</h1><div class="sub">現場のタブレットやパソコンから良品数・不良数を入力します。紙の作業指示書への手書きは不要です。</div></div></div>
      <div class="tiles">${list.length ? list.map(c => {
        const t = S.totals(c); const today_ = S.resOf(c.id).filter(r => r.start <= today() && r.end >= today());
        return `<a class="tile" href="#/production/${c.id}">
          <div class="tile-top"><span class="mono">${esc(c.orderNo)}</span>${ui.badge(c.status)}</div>
          <div class="tile-title">${esc(c.productName)}</div>
          <div class="small muted">${esc(S.customer(c.customerCode).name)} ・ ${esc(c.printSpec)}</div>
          <div class="tile-num"><b>${num(t.good)}</b> / ${num(c.qty)} 部</div>${ui.progress(t.good, c.qty)}
          <div class="small">納期 ${ui.dueTag(c.split ? c.split.nextDate : c.confirmedDue)} ${today_.length ? `・ 今日：${today_.map(r => esc(S.equip(r.equipId).name)).join('、')}` : ''}</div>
          ${c.splitRequested && !c.split ? '<div class="small warn-text">分納を営業に相談中</div>' : ''}</a>`;
      }).join('') : ui.empty('製造中の案件はありません')}</div>`;
  };

  V.productionInput = (root, { id }) => {
    const c = S.getCase(id);
    if (!c) { root.innerHTML = ui.empty('案件が見つかりません'); return; }
    const t = S.totals(c);
    const canEdit = S.can('制作') && (['受注済', '製造中'].includes(c.status) || c.status === '分納中');
    root.innerHTML = `
      <div class="page-head"><div><div class="crumb"><a href="#/production">製造実績の入力</a> / <span class="mono">${esc(c.orderNo)}</span></div>
        <h1>${esc(c.productName)} ${ui.badge(c.status)}</h1><div class="sub">${esc(S.customer(c.customerCode).name)} ・ <a href="#/case/${c.id}">案件の詳細</a> ・ <a href="#/doc/workorder/${c.id}">作業指示書</a></div></div></div>
      <div class="grid-2">
        <section class="card"><h2>作業の指示</h2>
          <dl class="kv"><dt>指示部数</dt><dd><b class="big-num">${num(c.qty)}</b> 部</dd><dt>用紙</dt><dd>${esc(c.paper)}</dd><dt>サイズ</dt><dd>${esc(c.size)}</dd>
          <dt>印刷仕様</dt><dd>${esc(c.printSpec)}</dd><dt>加工・外注</dt><dd>${esc(c.finishing)}</dd><dt>入稿データ</dt><dd>${esc(c.dataFile)}</dd>
          <dt>確定納期</dt><dd>${ui.dueTag(c.confirmedDue)}</dd>${c.split ? `<dt>分納</dt><dd>残りは ${fmtDate(c.split.nextDate)}</dd>` : ''}<dt>備考</dt><dd>${esc(c.notes) || '—'}</dd></dl>
          <h3>工程</h3><ul class="plain">${S.resOf(c.id).map(r => `<li><span class="chip ${r.state === '仮押さえ' ? 'tent' : 'fixed'}">${r.state}</span> ${esc(S.equip(r.equipId).name)} ${fmtDate(r.start)}${r.end !== r.start ? '〜' + fmtDate(r.end) : ''} ${r.note ? `<em class="small">${esc(r.note)}</em>` : ''}</li>`).join('')}</ul>
        </section>
        <section class="card">
          <div class="stat-row"><div><small>良品（累計）</small><b>${num(t.good)}</b></div><div><small>不良（累計）</small><b>${num(t.defect)}</b></div><div><small>出荷済み</small><b>${num(t.shipped)}</b></div><div><small>不足</small><b class="${t.shortage ? 'warn-text' : ''}">${num(t.shortage)}</b></div></div>
          ${ui.progress(t.good, c.qty)}
          ${canEdit ? `<form id="pf" class="prod-form">
            <label class="field"><span>今回の良品数</span><input name="good" type="number" inputmode="numeric" min="0" required></label>
            <label class="field"><span>今回の不良数</span><input name="defect" type="number" inputmode="numeric" min="0" value="0"></label>
            <label class="field"><span>メモ</span><input name="note" placeholder="例：2号機で紙詰まり"></label>
            <button class="btn primary big">実績を登録</button></form>` : (S.can('制作') ? '' : ui.denied('制作'))}
          <div id="after"></div>
          ${c.production.length ? `<h3>これまでの実績</h3><table class="tbl compact"><thead><tr><th>日時</th><th>担当</th><th class="num">良品</th><th class="num">不良</th><th>メモ</th></tr></thead><tbody>
            ${c.production.slice().reverse().map(p => `<tr><td>${esc(p.at)}</td><td>${esc(p.by)}</td><td class="num">${num(p.good)}</td><td class="num">${num(p.defect)}</td><td class="small">${esc(p.note)}</td></tr>`).join('')}</tbody></table>` : ''}
        </section>
      </div>`;
    const after = ui.$('#after', root);
    if (canEdit && c.production.length) {
      if (c.status === '分納中') {
        after.innerHTML = t.shippable > 0 ? `<div class="notice ok">残数のうち ${num(t.shippable)} 部が出荷できる状態です（出荷担当の画面に表示されています）。</div>` : '';
      } else if (t.good >= c.qty) {
        after.innerHTML = `<div class="notice ok">出荷する部数がそろいました。</div><button class="btn primary" id="handoff">出荷へ引き渡す</button>`;
      } else if (c.splitRequested && !c.split) {
        after.innerHTML = `<div class="notice info">分納を営業に相談中です。営業が顧客と合意すると、先行分を出荷へ引き渡します。</div>`;
      } else {
        after.innerHTML = `<div class="notice warn">あと ${num(c.qty - t.good)} 部足りません。続けて製造するか、次のどちらかを選んでください。</div>
          <div class="btn-row"><button class="btn ghost" id="rework">刷り直しの工程を予約</button><button class="btn ghost" id="split">納期に間に合わない：分納を営業に相談</button></div>`;
      }
    }
    const on = (sel, fn) => { const b = ui.$(sel, root); if (b) b.addEventListener('click', fn); };
    on('#handoff', () => { A.handoff(c); ui.toast('出荷担当へ引き渡しました'); ui.go('#/production'); });
    on('#rework', () => V.reworkModal(c));
    on('#split', () => { A.requestSplit(c); ui.toast('営業に分納を相談しました'); ui.render(); });
    const f = ui.$('#pf', root);
    if (f) f.addEventListener('submit', e => {
      e.preventDefault(); const d = ui.formData(f);
      if (!(Number(d.good) >= 0) || d.good === '') { ui.toast('良品数を入力してください', 'err'); return; }
      A.recordProduction(c, d); ui.toast(`良品 ${num(d.good)} 部を登録しました`); ui.render();
    });
  };

  /* ================= 経理：値引き承認 ================= */
  V.approvals = root => {
    const list = S.state.cases.filter(c => c.status === '承認待ち');
    const done = S.state.cases.filter(c => c.quote && ['承認', '差し戻し'].includes(c.quote.approval.status)).sort((a, b) => a.quote.approval.date < b.quote.approval.date ? 1 : -1);
    root.innerHTML = `<div class="page-head"><div><h1>値引き承認</h1><div class="sub">承認・差し戻しの結果は案件に記録され、営業の画面にすぐ反映されます（メールでの返信は不要です）。</div></div></div>
      <div class="notice info">承認者は現行の業務フローに合わせて経理としています。正式な承認者はご確認中です（提案書 2.3 の確認事項2）。</div>
      ${list.length ? list.map(c => `<section class="card"><h2>${ui.caseLink(c)} ${esc(c.productName)}</h2>${V.approvalBox(c)}
        ${S.can('経理') ? `<div class="form-grid"><label class="field span2"><span>コメント（差し戻しのときは必須）</span><input data-comment="${c.id}"></label></div>
        <div class="btn-row"><button class="btn primary" data-ok="${c.id}">承認する</button><button class="btn danger" data-ng="${c.id}">差し戻す</button></div>` : ui.denied('経理')}</section>`).join('')
        : `<section class="card">${ui.empty('承認待ちの見積はありません')}</section>`}
      <section class="card"><h2>これまでの承認</h2>${done.length ? `<table class="tbl"><thead><tr><th>案件</th><th>顧客</th><th class="num">値引額</th><th>結果</th><th>承認者</th><th>日付</th><th>コメント</th></tr></thead><tbody>
        ${done.map(c => `<tr><td>${ui.caseLink(c)}</td><td>${esc(S.customer(c.customerCode).name)}</td><td class="num">${yen(c.quote.discount)}</td><td>${esc(c.quote.approval.status)}</td><td>${esc(c.quote.approval.approver)}</td><td>${fmtDate(c.quote.approval.date)}</td><td class="small">${esc(c.quote.approval.comment)}</td></tr>`).join('')}
        </tbody></table>` : ui.empty('記録はまだありません')}</section>`;
    ui.$$('[data-ok]', root).forEach(b => b.addEventListener('click', () => { const c = S.getCase(b.dataset.ok); A.approve(c, ui.$(`[data-comment="${c.id}"]`, root).value.trim()); ui.toast(`${c.id} を承認しました`); ui.render(); }));
    ui.$$('[data-ng]', root).forEach(b => b.addEventListener('click', () => {
      const c = S.getCase(b.dataset.ng); const inp = ui.$(`[data-comment="${c.id}"]`, root);
      if (!inp.value.trim()) { ui.toast('差し戻しの理由を入力してください', 'err'); inp.focus(); return; }
      A.reject(c, inp.value.trim()); ui.toast(`${c.id} を差し戻しました`); ui.render();
    }));
  };

  /* ================= 経理：請求・入金（対象範囲は確認中） ================= */
  V.billing = root => {
    const list = S.state.cases.filter(c => c.shipments.length && c.quote);
    root.innerHTML = `<div class="page-head"><div><h1>請求・入金</h1><div class="sub">現行の業務フローには請求・入金の流れがないため、対象に含めるかをご確認中です（提案書 2.3 の確認事項1）。</div></div></div>
      <div class="notice warn">この画面は参考表示です。出荷済みの案件から「請求できる案件」を一覧にする例を示しています。請求書の発行・入金の記録は、対象範囲が決まってから作ります。</div>
      <section class="card"><h2>請求できる案件（出荷済み）</h2>${list.length ? `<table class="tbl hover"><thead><tr><th>案件</th><th>顧客</th><th>商品名</th><th>出荷</th><th class="num">税込金額</th><th>状況</th></tr></thead><tbody>
      ${list.map(c => `<tr data-href="#/case/${c.id}"><td>${ui.caseLink(c)}</td><td>${esc(S.customer(c.customerCode).name)}</td><td>${esc(c.productName)}</td><td>${num(S.totals(c).shipped)} / ${num(c.qty)}</td>
        <td class="num">${yen(S.calcQuote(c.quote).total)}</td><td>${ui.badge(c.status)}</td></tr>`).join('')}</tbody></table>` : ui.empty('対象の案件はありません')}</section>`;
    V.bindRows(root);
  };

  /* ================= 出荷：出荷登録 ================= */
  V.shipping = (root, { query }) => {
    const list = S.state.cases.filter(c => ['出荷待ち', '分納中'].includes(c.status) && S.totals(c).shippable > 0);
    const recent = S.state.cases.flatMap(c => c.shipments.map(s => ({ ...s, c }))).sort((a, b) => a.shipNo < b.shipNo ? 1 : -1).slice(0, 10);
    const sel = query.case && list.find(c => c.id === query.case) ? query.case : (list[0] && list[0].id);
    root.innerHTML = `<div class="page-head"><div><h1>出荷登録</h1><div class="sub">出荷日・実出荷数・追跡番号を登録すると、分納の残数と納品明細が自動で更新されます。</div></div></div>
      <div class="grid-2">
        <section class="card"><h2>出荷待ち <span class="count">${list.length}件</span></h2>
          ${list.length ? `<div class="pick-list">${list.map(c => { const t = S.totals(c); return `<a href="#/shipping?case=${c.id}" class="pick ${c.id === sel ? 'active' : ''}">
            <div><b>${esc(c.productName)}</b> <span class="mono small">${esc(c.orderNo)}</span></div>
            <div class="small">${esc(S.customer(c.customerCode).name)} → ${esc(c.deliveryTo)}</div>
            <div class="small">出荷できる数 <b>${num(t.shippable)}</b> ・ 残数 ${num(t.remaining)} ・ 納期 ${fmtDate(c.split && c.shipments.length ? c.split.nextDate : c.confirmedDue)}</div></a>`; }).join('')}</div>` : ui.empty('出荷待ちの案件はありません')}
        </section>
        <section class="card" id="ship-form"></section>
      </div>
      <section class="card"><h2>最近の出荷</h2>${recent.length ? `<table class="tbl"><thead><tr><th>出荷番号</th><th>受注番号</th><th>出荷日</th><th>顧客名</th><th>納品先</th><th>商品名</th><th>分納回</th><th class="num">実出荷数</th><th>配送業者</th><th>追跡番号</th></tr></thead><tbody>
        ${recent.map(s => `<tr><td class="mono">${s.shipNo}</td><td class="mono">${esc(s.c.orderNo)}</td><td>${fmtDate(s.date)}</td><td>${esc(S.customer(s.c.customerCode).name)}</td><td class="small">${esc(s.c.deliveryTo)}</td><td>${esc(s.c.productName)}</td>
          <td>${s.c.shipments.findIndex(x => x.shipNo === s.shipNo) + 1}</td><td class="num">${num(s.qty)}</td><td>${esc(s.carrier)}</td><td class="mono">${esc(s.tracking)}</td></tr>`).join('')}</tbody></table>` : ui.empty('出荷の記録はありません')}</section>`;
    const box = ui.$('#ship-form', root);
    const c = sel && S.getCase(sel);
    if (!c) { box.innerHTML = `<h2>出荷の登録</h2>${ui.empty('左の一覧から案件を選んでください')}`; return; }
    if (!S.can('出荷')) { box.innerHTML = `<h2>出荷の登録</h2>${ui.denied('出荷')}`; return; }
    const t = S.totals(c);
    const planned = c.split && !c.shipments.length ? Math.min(c.split.firstQty, t.shippable) : t.shippable;
    box.innerHTML = `<h2>${esc(c.productName)} の出荷</h2>
      <div class="check-box"><h3>現物との照合</h3>
        <label class="check"><input type="checkbox" class="vc"> 受注番号 <b class="mono">${esc(c.orderNo)}</b> ・ 商品名「${esc(c.productName)}」</label>
        <label class="check"><input type="checkbox" class="vc"> 仕様 ${esc([c.size, c.paper].filter(Boolean).join(' / '))}</label>
        <label class="check"><input type="checkbox" class="vc"> 納品先 ${esc(c.deliveryTo)}</label>
        <div class="btn-row"><a class="btn ghost small" href="#/doc/label/${c.id}">配送ラベルを印刷</a></div></div>
      <form id="sf" class="form-grid">
        <label class="field"><span>出荷日</span><input type="date" name="date" value="${today()}" required></label>
        <label class="field"><span>実出荷数（最大 ${num(t.shippable)}）</span><input type="number" name="qty" min="1" max="${t.shippable}" value="${planned}" required></label>
        <label class="field"><span>配送業者</span><select name="carrier">${PL.C.CARRIERS.map(x => `<option>${x}</option>`).join('')}</select></label>
        <label class="field"><span>追跡番号</span><input name="tracking"></label>
        <label class="field span2"><span>備考</span><input name="note"></label>
        <div class="span2" id="ship-note"></div>
        <div class="span2"><button class="btn primary">出荷を登録</button></div></form>`;
    const f = ui.$('#sf', box);
    const note = () => {
      const q = Number(f.qty.value) || 0; const rest = t.remaining - q;
      ui.$('#ship-note', box).innerHTML = rest > 0 ? (c.split ? `<div class="notice info">分納：今回 ${num(q)} 部、残り ${num(rest)} 部は ${fmtDate(c.split.nextDate)} の予定です。</div>`
        : `<div class="notice warn">受注部数より ${num(rest)} 部少なく、分納の合意がありません。営業に確認してください。</div>`) : `<div class="notice ok">これで全数（${num(c.qty)} 部）の出荷になります。</div>`;
    };
    f.qty.addEventListener('input', note); note();
    f.addEventListener('submit', e => {
      e.preventDefault(); const d = ui.formData(f); const q = Number(d.qty);
      if (q < 1 || q > t.shippable) { ui.toast(`実出荷数は 1〜${num(t.shippable)} の範囲で入力してください`, 'err'); return; }
      if (q < t.remaining && !c.split) { ui.toast('分納の合意がないため、全数を出荷してください（営業に確認）', 'err'); return; }
      if (ui.$$('.vc', box).some(x => !x.checked)) { ui.toast('現物との照合にチェックを入れてください', 'err'); return; }
      const no = A.registerShipment(c, d); ui.toast(`${no} を登録しました。営業の納品明細に反映されます`); ui.go('#/shipping');
    });
  };

  /* ================= 営業：納品明細 ================= */
  V.details = root => {
    const all = S.state.cases.flatMap(c => c.shipments.map(s => ({ s, c })));
    const pending = all.filter(x => !x.s.detailSent);
    const sent = all.filter(x => x.s.detailSent).sort((a, b) => a.s.date < b.s.date ? 1 : -1).slice(0, 10);
    const row = ({ s, c }) => { const r = S.detailRow(c, s.shipNo); return `<tr><td class="mono">${s.shipNo}</td><td>${ui.caseLink(c)}</td><td>${esc(S.customer(c.customerCode).name)}${S.state.templates[c.customerCode] ? ' <span class="badge s-sent">指定書式</span>' : ''}</td>
      <td>${esc(c.productName)}</td><td>${fmtDate(s.date)}</td><td class="num">${num(s.qty)}</td><td class="num">${num(r.remaining)}</td>
      <td><a class="btn ${s.detailSent ? 'ghost' : 'primary'} small" href="#/doc/delivery/${c.id}/${s.shipNo}">${s.detailSent ? '表示' : '確認して送付'}</a></td></tr>`; };
    const head = '<thead><tr><th>出荷番号</th><th>案件</th><th>顧客</th><th>商品名</th><th>納品日</th><th class="num">今回</th><th class="num">残数</th><th></th></tr></thead>';
    root.innerHTML = `<div class="page-head"><div><h1>納品明細</h1><div class="sub">出荷の記録から、顧客ごとに登録した書式（列の並び・見出し）で明細を自動で作ります。受注台帳と出荷台帳を見比べる作業は不要です。</div></div>
      <a class="btn ghost" href="#/templates">書式の設定</a></div>
      <section class="card"><h2>未送付 <span class="count">${pending.length}件</span></h2>${pending.length ? `<table class="tbl">${head}<tbody>${pending.map(row).join('')}</tbody></table>` : ui.empty('未送付の納品明細はありません')}</section>
      <section class="card"><h2>送付済み（最近）</h2>${sent.length ? `<table class="tbl">${head}<tbody>${sent.map(row).join('')}</tbody></table>` : ui.empty('まだありません')}</section>`;
  };
})(window.PL);
