/* PrintLink — 顧客向けページ：見積依頼／依頼・取引の履歴／再注文／納品状況
 * 公開範囲はご確認中（提案書 2.3 の確認事項6）。顧客は自社の情報だけを見られる。
 */
(function (PL) {
  'use strict';
  const { esc, yen, num, fmtDate, today } = PL.h;
  const S = PL.store, A = PL.actions, ui = PL.ui, V = PL.views;
  const me = () => S.role();
  const pstatus = c => ui.badge(c.status, PL.C.PORTAL_STATUS[c.status]);
  const mine = () => S.casesOf(me().customerCode).sort((a, b) => a.receivedAt < b.receivedAt ? 1 : -1);

  V.portal = root => {
    const cu = S.customer(me().customerCode);
    const cs = mine();
    const waiting = cs.filter(c => c.status === '見積送付済' && !c.quote.expired);
    const active = cs.filter(c => S.isOpen(c) && c.status !== '見積送付済');
    const past = cs.filter(c => c.status === '完了').slice(0, 3);
    root.innerHTML = `
      <div class="page-head"><div><h1>${esc(cu.name)} 様のページ</h1><div class="sub">お見積りのご依頼、進み具合の確認、過去のご注文と同じ内容での再注文ができます。</div></div>
        <a class="btn primary" href="#/portal/new">＋ 見積を依頼する</a></div>
      ${waiting.length ? `<section class="card highlight"><h2>お見積りのご確認をお願いします</h2>${waiting.map(c => `<div class="pick"><b>${esc(c.productName)}</b> ${num(c.qty)}部 ・ 税込 ${yen(S.calcQuote(c.quote).total)} ・ 納期 ${fmtDate(c.answeredDue)} ・ 有効期限 ${fmtDate(c.quote.validUntil)}
        <a class="btn primary small" href="#/portal/case/${c.id}">内容を確認して発注</a></div>`).join('')}</section>` : ''}
      <section class="card"><h2>進行中のご依頼</h2>${active.length ? portalTable(active) : ui.empty('進行中のご依頼はありません')}</section>
      <section class="card"><h2>最近のご注文 <a class="small" href="#/portal/history">すべての履歴 →</a></h2>${past.length ? past.map(c => `<div class="pick">
        <b>${esc(c.productName)}</b> ${num(c.qty)}部 ・ ${esc([c.size, c.paper, c.printSpec].filter(Boolean).join(' / '))} ・ 納品 ${fmtDate(c.shipments.length ? c.shipments[c.shipments.length - 1].date : '')}
        <a class="btn ghost small" href="#/portal/new?copy=${c.id}">同じ内容で再注文</a></div>`).join('') : ui.empty('まだご注文はありません')}</section>`;
    V.bindRows(root);
  };
  function portalTable(list) {
    return `<table class="tbl hover"><thead><tr><th>ご依頼日</th><th>商品名</th><th class="num">部数</th><th>状況</th><th>納期</th><th>お届け</th></tr></thead><tbody>
      ${list.map(c => { const t = S.totals(c); return `<tr data-href="#/portal/case/${c.id}"><td>${fmtDate(c.receivedAt)}</td><td>${esc(c.productName)}</td><td class="num">${num(c.qty)}</td><td>${pstatus(c)}</td>
        <td>${fmtDate(c.confirmedDue || c.answeredDue || c.desiredDue)}${!c.answeredDue && c.desiredDue ? '<small class="muted">（ご希望）</small>' : ''}</td><td>${t.shipped ? `${num(t.shipped)} / ${num(c.qty)}` : '—'}</td></tr>`; }).join('')}</tbody></table>`;
  }

  V.portalHistory = root => {
    const cs = mine();
    root.innerHTML = `<div class="page-head"><div><h1>取引の履歴</h1><div class="sub">これまでのご依頼・お見積り・ご注文・お届けの記録です。</div></div></div>
      <section class="card">${cs.length ? portalTable(cs) : ui.empty('履歴はありません')}</section>`;
    V.bindRows(root);
  };

  V.portalNew = (root, { query }) => {
    const src = query.copy ? S.getCase(query.copy) : null;
    if (src && src.customerCode !== me().customerCode) { root.innerHTML = ui.empty('表示できません'); return; }
    const init = src ? Object.assign({}, src, { desiredDue: '', notes: '', dataFile: '' }) : { deliveryTo: S.customer(me().customerCode).name };
    root.innerHTML = `<div class="page-head"><div><h1>${src ? '同じ内容で再注文' : '見積を依頼する'}</h1><div class="sub">ご入力の内容は担当営業に届き、制作の空き状況を確認してからお見積りと納期をお知らせします。</div></div></div>
      ${src ? `<div class="notice info">前回のご注文「${esc(src.productName)}」（${fmtDate(src.receivedAt)}）の内容を写しています。部数や納期を変えてお送りください。</div>` : ''}
      <form class="card" id="pf">${V.caseForm(init, { portal: true })}<div class="form-actions"><a class="btn ghost" href="#/portal">キャンセル</a><button class="btn primary">この内容で依頼する</button></div></form>`;
    ui.$('#pf', root).addEventListener('submit', e => {
      e.preventDefault(); const d = ui.formData(e.target);
      d.customerCode = me().customerCode;
      const last = S.casesOf(d.customerCode).find(c => c.salesRep); d.salesRep = last ? last.salesRep : '佐藤';
      const c = A.createCase(d, { source: '顧客向けページ', copiedFrom: src ? src.id : '', quoteLines: src && src.quote ? src.quote.lines : null });
      ui.toast('ご依頼を受け付けました'); ui.go('#/portal/case/' + c.id);
    });
  };

  V.portalCase = (root, { id }) => {
    const c = S.getCase(id);
    if (!c || c.customerCode !== me().customerCode) { root.innerHTML = ui.empty('表示できるご依頼がありません'); return; }
    const t = S.totals(c); const qt = c.quote ? S.calcQuote(c.quote) : null;
    const canOrder = c.status === '見積送付済' && !c.quote.expired;
    root.innerHTML = `
      <div class="page-head"><div><div class="crumb"><a href="#/portal">マイページ</a> / ${esc(c.productName)}</div><h1>${esc(c.productName)} ${pstatus(c)}</h1>
        <div class="sub">ご依頼日 ${fmtDate(c.receivedAt)} ・ 担当 ${esc(c.salesRep)}</div></div>
        <div class="btn-row">${c.quote && c.quote.issueDate ? `<a class="btn ghost" href="#/doc/quote/${c.id}">見積書</a>` : ''}${c.status === '完了' ? `<a class="btn ghost" href="#/portal/new?copy=${c.id}">同じ内容で再注文</a>` : ''}</div></div>
      ${ui.stepper(c)}
      ${canOrder ? `<section class="card highlight"><h2>お見積り</h2>
        <p>税込 <b class="big-num">${yen(qt.total)}</b>（税抜 ${yen(qt.net)}）・ 納期 <b>${fmtDate(c.answeredDue)}</b> ・ 有効期限 ${fmtDate(c.quote.validUntil)}</p>
        ${c.desiredDue && c.answeredDue > c.desiredDue ? `<div class="notice warn">ご希望の納期（${fmtDate(c.desiredDue)}）には間に合わないため、${fmtDate(c.answeredDue)} でのお届けをご提案しています。</div>` : ''}
        <p class="small">有効期限まで、この納期で製造の枠を確保しています。</p>
        <div class="btn-row"><button class="btn primary" id="order">発注する</button><button class="btn ghost" id="decline">今回は見送る</button></div></section>` : ''}
      ${c.status === '見積送付済' && c.quote.expired ? '<div class="notice warn">お見積りの有効期限が切れました。発注をご希望の場合は担当営業にご連絡いただくか、再度ご依頼ください。</div>' : ''}
      <div class="grid-2">
        <section class="card"><h2>ご依頼の内容</h2><dl class="kv"><dt>部数</dt><dd>${num(c.qty)} 部</dd><dt>用紙</dt><dd>${esc(c.paper) || '—'}</dd><dt>サイズ</dt><dd>${esc(c.size) || '—'}</dd>
          <dt>印刷</dt><dd>${esc(c.printSpec) || '—'}</dd><dt>加工</dt><dd>${esc(c.finishing) || '—'}</dd><dt>納品先</dt><dd>${esc(c.deliveryTo) || '—'}</dd>
          <dt>ご希望の納期</dt><dd>${fmtDate(c.desiredDue)}</dd><dt>お約束の納期</dt><dd>${fmtDate(c.confirmedDue || c.answeredDue)}</dd></dl></section>
        <section class="card"><h2>お届けの状況</h2>
          ${c.orderNo ? `<div class="stat-row"><div><small>ご注文数</small><b>${num(c.qty)}</b></div><div><small>お届け済み</small><b>${num(t.shipped)}</b></div><div><small>残り</small><b>${num(t.remaining)}</b></div></div>${ui.progress(t.shipped, c.qty)}` : '<p class="muted">ご注文後に表示されます。</p>'}
          ${c.split && t.remaining ? `<div class="notice info">残りの ${num(t.remaining)} 部は ${fmtDate(c.split.nextDate)} にお届けの予定です。</div>` : ''}
          ${c.shipments.length ? `<table class="tbl compact"><thead><tr><th>発送日</th><th class="num">部数</th><th>配送</th><th>追跡番号</th><th>明細</th></tr></thead><tbody>
            ${c.shipments.map(s => `<tr><td>${fmtDate(s.date)}</td><td class="num">${num(s.qty)}</td><td>${esc(s.carrier)}</td><td class="mono">${esc(s.tracking)}</td><td>${s.detailSent ? `<a href="#/doc/delivery/${c.id}/${s.shipNo}">納品明細</a>` : '<span class="muted small">準備中</span>'}</td></tr>`).join('')}</tbody></table>` : ''}
        </section></div>`;
    const ob = ui.$('#order', root);
    if (ob) ob.addEventListener('click', () => ui.modal('発注', `<form id="of"><p>「${esc(c.productName)}」${num(c.qty)}部を、税込 ${yen(qt.total)}・納期 ${fmtDate(c.answeredDue)} で発注します。</p>
      <label class="field"><span>入稿データのファイル名 <i>必須</i></span><input name="dataFile" required placeholder="例：poster_final.pdf"></label>
      <p class="small muted">※ データのアップロード機能はバックエンドの実装後に対応します。</p>
      <div class="modal-actions"><button type="button" class="btn ghost" data-close>キャンセル</button><button class="btn primary">発注する</button></div></form>`,
    (m, close) => ui.$('#of', m).addEventListener('submit', e => {
      e.preventDefault(); A.registerOrder(c, { dataFile: ui.formData(e.target).dataFile }, false); close(); ui.toast('ご発注ありがとうございます'); ui.render();
    })));
    const db = ui.$('#decline', root);
    if (db) db.addEventListener('click', () => ui.confirm('今回は見送る', 'このお見積りでのご注文を見送ります。よろしいですか。', reason => { A.markLost(c, '顧客が見送り：' + reason); ui.render(); }, { okLabel: '見送る', input: '差し支えなければ理由' }));
  };
})(window.PL);
