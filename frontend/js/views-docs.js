/* PrintLink — 帳票（案件データから自動で作る）：見積書／作業指示書／配送ラベル／納品明細 */
(function (PL) {
  'use strict';
  const { esc, yen, num, fmtDate, fmtDateLong, today } = PL.h;
  const S = PL.store, A = PL.actions, ui = PL.ui, V = PL.views;
  const ISSUER = '○○印刷株式会社'; // 発行元（仮の表記。提案書の提出先と同じ）

  const toolbar = (c, extra = '') => {
    const u = S.role();
    const back = u.dept === '顧客' ? `#/portal/case/${c.id}` : `#/case/${c.id}`;
    return `<div class="doc-toolbar no-print"><a class="btn ghost" href="${back}">← 案件へ戻る</a><button class="btn ghost" onclick="window.print()">印刷 / PDF に保存</button>${extra}</div>`;
  };
  const guardCustomer = (root, c) => {
    const u = S.role();
    if (!c || (u.dept === '顧客' && c.customerCode !== u.customerCode)) { root.innerHTML = ui.empty('表示できる帳票がありません'); return false; }
    return true;
  };

  /* ---------- 見積書 ---------- */
  V.docQuote = (root, { id }) => {
    const c = S.getCase(id);
    if (!guardCustomer(root, c) || !c.quote) { if (c && !c.quote) root.innerHTML = ui.empty('見積はまだ作成されていません'); return; }
    const cu = S.customer(c.customerCode); const r = S.calcQuote(c.quote); const ap = c.quote.approval;
    root.innerHTML = toolbar(c) + `<article class="paper">
      <h1 class="doc-title">御 見 積 書</h1>
      <div class="doc-head"><div><div class="to">${esc(cu.name)} 御中</div><p>下記のとおりお見積り申し上げます。</p>
        <div class="doc-total">お見積金額（税込）<b>${yen(r.total)}</b></div>
        <table class="doc-kv"><tr><th>商品名</th><td>${esc(c.productName)}</td></tr><tr><th>部数</th><td>${num(c.qty)} 部</td></tr>
        <tr><th>仕様</th><td>${esc([c.size, c.paper, c.printSpec, c.finishing].filter(Boolean).join(' / '))}</td></tr>
        <tr><th>回答納期</th><td>${fmtDateLong(c.answeredDue)}</td></tr><tr><th>有効期限</th><td>${fmtDateLong(c.quote.validUntil)}</td></tr></table></div>
        <div class="doc-issuer"><table class="doc-kv"><tr><th>見積番号</th><td class="mono">${esc(c.quoteNo)}</td></tr><tr><th>発行日</th><td>${c.quote.issueDate ? fmtDateLong(c.quote.issueDate) : '（未発行・下書き）'}</td></tr></table>
          <p><b>${ISSUER}</b><br>担当：${esc(c.salesRep)}</p>
          ${c.quote.discount > 0 ? `<div class="stamp ${ap.status === '承認' ? '' : 'pending'}">値引き承認<br>${ap.status === '承認' ? `${esc(ap.approver)}<br>${fmtDate(ap.date)}` : esc(ap.status === 'none' ? '未承認' : ap.status)}</div>` : ''}</div></div>
      <table class="doc-table"><thead><tr><th>品目</th><th>仕様</th><th class="num">数量</th><th>単位</th><th class="num">単価（税抜）</th><th class="num">金額（税抜）</th></tr></thead><tbody>
        ${c.quote.lines.map(l => `<tr><td>${esc(l.name)}</td><td>${esc(l.spec)}</td><td class="num">${num(l.qty)}</td><td>${esc(l.unit)}</td><td class="num">${yen(l.unitPrice)}</td><td class="num">${yen(l.qty * l.unitPrice)}</td></tr>`).join('')}
      </tbody><tfoot>
        <tr><th colspan="5">小計</th><td class="num">${yen(r.subtotal)}</td></tr>
        ${r.discount ? `<tr><th colspan="5">値引額（税抜）</th><td class="num">−${yen(r.discount)}</td></tr>` : ''}
        <tr><th colspan="5">税抜合計</th><td class="num">${yen(r.net)}</td></tr>
        <tr><th colspan="5">消費税（${c.quote.taxRate}%）</th><td class="num">${yen(r.tax)}</td></tr>
        <tr class="grand"><th colspan="5">税込合計</th><td class="num">${yen(r.total)}</td></tr></tfoot></table>
      ${c.quote.remarks ? `<p class="small">備考：${esc(c.quote.remarks)}</p>` : ''}
      <p class="doc-foot small">案件番号 ${esc(c.id)} ／ 受付番号 ${esc(c.receiptNo)} — PrintLink の案件データから自動で作成</p></article>`;
  };

  /* ---------- 作業指示書（紙に印刷しなくても画面で見られる） ---------- */
  V.docWorkorder = (root, { id }) => {
    const c = S.getCase(id);
    if (!c || S.role().dept === '顧客') { root.innerHTML = ui.empty('表示できる帳票がありません'); return; }
    const cu = S.customer(c.customerCode); const t = S.totals(c);
    const row = (k, v) => `<tr><th>${k}</th><td>${v || '<span class="muted">—</span>'}</td></tr>`;
    root.innerHTML = toolbar(c) + `<article class="paper">
      <h1 class="doc-title">作 業 指 示 書</h1>
      <div class="notice info no-print">良品数・不良数は「製造実績の入力」画面から入力します。この指示書は常に最新の実績を表示します。</div>
      <div class="doc-cols"><table class="doc-kv">
        ${row('受注番号', `<span class="mono">${esc(c.orderNo)}</span>`)}${row('発行日', fmtDate(today()))}${row('営業担当', esc(c.salesRep))}${row('制作担当', esc(c.prodRep))}
        ${row('顧客名', esc(cu.name))}${row('商品名', `<b>${esc(c.productName)}</b>`)}${row('指示部数', `<b>${num(c.qty)}</b> 部`)}${row('用紙', esc(c.paper))}${row('仕上がりサイズ', esc(c.size))}
        ${row('印刷仕様', esc(c.printSpec))}${row('加工・外注指示', esc(c.finishing))}${row('入稿データ名', esc(c.dataFile))}</table>
        <table class="doc-kv">${row('確定納期', fmtDateLong(c.confirmedDue))}${row('納品先', esc(c.deliveryTo))}${row('引渡日', c.handedOff ? '引渡済' : '')}
        ${row('良品数', `${num(t.good)} 部`)}${row('不良数', `${num(t.defect)} 部`)}${row('不足時の対応', c.split ? '分納' : (c.splitRequested ? '分納を相談中' : (S.resOf(c.id).some(r => r.note === '刷り直し') ? '刷り直し' : '')))}
        ${row('分納指示', c.split ? `先に ${num(c.split.firstQty)} 部、残りは ${fmtDate(c.split.nextDate)}` : '')}${row('備考', esc(c.notes))}</table></div>
      <h3>工程</h3><table class="doc-table"><thead><tr><th>工程区分</th><th>設備・外注先</th><th>予定開始</th><th>予定終了</th><th>状態</th><th>備考</th></tr></thead><tbody>
        ${S.resOf(c.id).map(r => { const e = S.equip(r.equipId); return `<tr><td>${esc(e.kind)}</td><td>${esc(e.name)}</td><td>${fmtDate(r.start)}</td><td>${fmtDate(r.end)}</td><td>${r.state}</td><td>${esc(r.note)}</td></tr>`; }).join('')}</tbody></table>
      <p class="doc-foot small">案件番号 ${esc(c.id)} — PrintLink の案件データから自動で作成</p></article>`;
  };

  /* ---------- 配送ラベル ---------- */
  V.docLabel = (root, { id }) => {
    const c = S.getCase(id);
    if (!c || S.role().dept === '顧客') { root.innerHTML = ui.empty('表示できる帳票がありません'); return; }
    const cu = S.customer(c.customerCode); const t = S.totals(c);
    const back = `<a class="btn ghost" href="#/shipping?case=${c.id}">出荷登録へ</a>`;
    root.innerHTML = toolbar(c, back) + `<article class="paper label">
      <div class="label-to"><small>お届け先</small><div class="big">${esc(c.deliveryTo || cu.name)}</div><div>${esc(cu.address)}</div><div>${esc(cu.tel)}</div></div>
      <div class="label-from"><small>ご依頼主</small>${ISSUER}</div>
      <table class="doc-kv"><tr><th>受注番号</th><td class="mono big">${esc(c.orderNo)}</td></tr><tr><th>品名</th><td>${esc(c.productName)}</td></tr>
      <tr><th>数量</th><td>${num(Math.min(t.shippable, c.split && !c.shipments.length ? c.split.firstQty : t.shippable))} 部${c.shipments.length || c.split ? `（分納 第${c.shipments.length + 1}回）` : ''}</td></tr></table>
      <div class="barcode mono">*${esc(c.orderNo)}*</div></article>`;
  };

  /* ---------- 納品明細（顧客ごとの書式） ---------- */
  V.docDelivery = (root, { id, ship }) => {
    const c = S.getCase(id);
    if (!guardCustomer(root, c)) return;
    const sh = c.shipments.find(s => s.shipNo === ship);
    if (!sh) { root.innerHTML = ui.empty('出荷が見つかりません'); return; }
    const cu = S.customer(c.customerCode); const cols = S.template(c.customerCode); const r = S.detailRow(c, ship);
    const cell = (k, v) => ['deliveryDate', 'nextDate'].includes(k) ? (v ? fmtDate(v) : '') : (['orderQty', 'thisQty', 'prevTotal', 'remaining'].includes(k) ? num(v) : v);
    const isStaff = S.can('営業');
    const extra = `<button class="btn ghost" id="csv">Excel 用 CSV をダウンロード</button>${isStaff && !sh.detailSent ? '<button class="btn primary" id="sent">送付済みにする</button>' : ''}`;
    root.innerHTML = toolbar(c, extra) + `<article class="paper">
      <h1 class="doc-title">納 品 明 細</h1>
      <div class="doc-head"><div class="to">${esc(cu.name)} 御中</div><div class="doc-issuer"><b>${ISSUER}</b><br>${fmtDateLong(sh.date)}</div></div>
      <p class="small no-print muted">${S.state.templates[c.customerCode] ? `${esc(cu.name)} 様の指定書式（列の並び・見出し）で作成しています。` : '標準書式（納品明細.xlsx と同じ列順）で作成しています。'}</p>
      <div class="scroll-x"><table class="doc-table xl"><thead><tr>${cols.map(col => `<th>${esc(col.label)}</th>`).join('')}</tr></thead>
      <tbody><tr>${cols.map(col => `<td>${esc(cell(col.key, r[col.key]))}</td>`).join('')}</tr></tbody></table></div>
      ${sh.detailSent ? '<p class="small muted">この明細は送付済みです。</p>' : ''}
      <p class="doc-foot small">出荷番号 ${esc(sh.shipNo)} ／ 受注番号 ${esc(c.orderNo)} — 出荷の記録から自動で作成</p></article>
      ${isStaff && !sh.detailSent ? '<p class="small muted no-print">※ メールでの自動送付はバックエンドの実装後に対応します。今は CSV を保存して送付し、「送付済みにする」を押してください。</p>' : ''}`;
    ui.$('#csv', root).addEventListener('click', () => {
      const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const csv = '﻿' + [cols.map(col => q(col.label)).join(','), cols.map(col => q(cell(col.key, r[col.key]))).join(',')].join('\r\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      a.download = `納品明細_${cu.name}_${sh.shipNo}.csv`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    const sb = ui.$('#sent', root);
    if (sb) sb.addEventListener('click', () => { A.markDetailSent(c, ship); ui.toast('送付済みにしました'); ui.go('#/details'); });
  };
})(window.PL);
