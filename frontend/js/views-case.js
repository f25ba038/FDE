/* PrintLink — 案件詳細（1つの案件の受付〜納品をこの画面で追える） */
(function (PL) {
  'use strict';
  const { esc, yen, num, fmtDate, today, addDays } = PL.h;
  const S = PL.store, A = PL.actions, ui = PL.ui, V = PL.views;

  const kv = rows => `<dl class="kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v === '' || v == null ? '<span class="muted">—</span>' : v}</dd>`).join('')}</dl>`;

  V.caseDetail = (root, { id }) => {
    const c = S.getCase(id);
    if (!c) { root.innerHTML = ui.empty('案件が見つかりません'); return; }
    const cu = S.customer(c.customerCode); const t = S.totals(c);
    const qt = c.quote ? S.calcQuote(c.quote) : null;
    const resv = S.resOf(c.id, true);
    const owner = S.nextOwner(c);

    root.innerHTML = `
      <div class="page-head"><div>
        <div class="crumb"><a href="#/cases">案件一覧</a> / <span class="mono">${esc(c.id)}</span></div>
        <h1>${esc(c.productName)} ${ui.badge(c.status)}</h1>
        <div class="sub"><a href="#/customer/${cu.code}">${esc(cu.name)}</a>（${esc(cu.code)}） ・ 営業 ${esc(c.salesRep || '—')} ・ 制作 ${esc(c.prodRep || '—')} ・ ${esc(c.source)}
          <br><span class="mono small">受付 ${esc(c.receiptNo)}${c.quoteNo ? ' → 見積 ' + esc(c.quoteNo) : ''}${c.orderNo ? ' → 受注 ' + esc(c.orderNo) : ''}${c.shipments.length ? ' → 出荷 ' + c.shipments.map(s => s.shipNo).join(', ') : ''}</span></div>
      </div>
      <div class="btn-row">
        ${c.quote ? `<a class="btn ghost" href="#/doc/quote/${c.id}">見積書</a>` : ''}
        ${c.orderNo ? `<a class="btn ghost" href="#/doc/workorder/${c.id}">作業指示書</a>` : ''}
        ${S.can('営業') ? `<a class="btn ghost" href="#/new?copy=${c.id}">写して再見積</a>` : ''}
      </div></div>
      ${ui.stepper(c)}
      <div class="detail-grid">
        <div class="detail-main">
          <section class="card action-card" id="action"></section>
          <section class="card"><h2>案件の内容 ${S.can('営業') && ['受付', '納期確認中', '見積作成中'].includes(c.status) ? '<button class="btn ghost small" id="edit-case">編集</button>' : ''}</h2>
            ${kv([
              ['部数', `<b>${num(c.qty)}</b> 部`], ['用紙', esc(c.paper)], ['仕上がりサイズ', esc(c.size)], ['印刷仕様', esc(c.printSpec)],
              ['加工・外注', esc(c.finishing)], ['入稿データ', esc(c.dataFile)], ['納品先', esc(c.deliveryTo)], ['備考', esc(c.notes)],
            ])}
          </section>
          <section class="card"><h2>納期と工程</h2>
            <div class="due-line">
              <div><small>希望納期</small><b>${fmtDate(c.desiredDue)}</b></div><span>→</span>
              <div><small>回答納期</small><b>${fmtDate(c.answeredDue)}</b></div><span>→</span>
              <div><small>確定納期</small><b>${fmtDate(c.confirmedDue)}</b></div>
              ${c.split ? `<span>→</span><div><small>分納の次回予定</small><b>${fmtDate(c.split.nextDate)}</b></div>` : ''}
            </div>
            ${c.answeredDue && c.desiredDue && c.answeredDue > c.desiredDue ? '<div class="notice warn">希望納期に間に合わないため、代替の納期を回答しています。</div>' : ''}
            ${c.dueNote ? `<p class="small">制作からのメモ：${esc(c.dueNote)}</p>` : ''}
            ${resv.length ? `<table class="tbl compact"><thead><tr><th>設備</th><th>期間</th><th>状態</th><th>メモ</th></tr></thead><tbody>
              ${resv.map(r => `<tr class="${r.state === '解放' ? 'struck' : ''}"><td>${esc(S.equip(r.equipId).name)}</td><td>${fmtDate(r.start)}${r.end !== r.start ? '〜' + fmtDate(r.end) : ''}</td>
              <td><span class="chip ${r.state === '仮押さえ' ? 'tent' : r.state === '確定' ? 'fixed' : 'released'}">${r.state}</span></td><td class="small">${esc(r.note)}</td></tr>`).join('')}</tbody></table>
              <a class="small" href="#/schedule">工程表で見る →</a>` : '<p class="muted small">工程はまだ予約されていません。</p>'}
          </section>
          ${c.quote ? `<section class="card"><h2>見積 <span class="mono small">${esc(c.quoteNo)}</span> ${c.quote.expired ? '<span class="badge s-lost">有効期限切れ</span>' : ''}</h2>
            <table class="tbl compact"><thead><tr><th>品目</th><th>仕様</th><th class="num">数量</th><th>単位</th><th class="num">単価</th><th class="num">金額</th></tr></thead><tbody>
            ${c.quote.lines.map(l => `<tr><td>${esc(l.name)}</td><td>${esc(l.spec)}</td><td class="num">${num(l.qty)}</td><td>${esc(l.unit)}</td><td class="num">${yen(l.unitPrice)}</td><td class="num">${yen(l.qty * l.unitPrice)}</td></tr>`).join('')}
            </tbody></table>
            <div class="totals">小計 ${yen(qt.subtotal)}${qt.discount ? ` − 値引 ${yen(qt.discount)}` : ''} ＝ 税抜 ${yen(qt.net)} ／ 消費税 ${yen(qt.tax)} ／ <b>税込 ${yen(qt.total)}</b></div>
            <div class="small muted">発行日 ${fmtDate(c.quote.issueDate)} ・ 有効期限 ${fmtDate(c.quote.validUntil)}
              ${c.quote.approval.status !== 'none' ? ` ・ 値引き承認：<b>${esc(c.quote.approval.status)}</b>${c.quote.approval.approver ? `（${esc(c.quote.approval.approver)} ${fmtDate(c.quote.approval.date)}）` : ''}${c.quote.approval.comment ? ` 「${esc(c.quote.approval.comment)}」` : ''}` : ''}</div>
          </section>` : ''}
          ${c.orderNo ? `<section class="card"><h2>製造と出荷</h2>
            <div class="stat-row">
              <div><small>指示部数</small><b>${num(c.qty)}</b></div><div><small>良品（累計）</small><b>${num(t.good)}</b></div><div><small>不良（累計）</small><b>${num(t.defect)}</b></div>
              <div><small>出荷済み</small><b>${num(t.shipped)}</b></div><div><small>残数</small><b class="${t.remaining ? 'warn-text' : ''}">${num(t.remaining)}</b></div></div>
            ${ui.progress(t.shipped, c.qty)}
            ${c.production.length ? `<h3>製造実績</h3><table class="tbl compact"><thead><tr><th>入力日時</th><th>担当</th><th class="num">良品</th><th class="num">不良</th><th>メモ</th></tr></thead><tbody>
              ${c.production.map(p => `<tr><td>${esc(p.at)}</td><td>${esc(p.by)}</td><td class="num">${num(p.good)}</td><td class="num">${num(p.defect)}</td><td class="small">${esc(p.note)}</td></tr>`).join('')}</tbody></table>` : ''}
            ${c.split ? `<div class="notice info">分納：先に ${num(c.split.firstQty)}部、残りは ${fmtDate(c.split.nextDate)} にお届け（${esc(c.split.by)} が ${esc(c.split.agreedAt)} に顧客と合意）</div>` : ''}
            ${c.shipments.length ? `<h3>出荷</h3><table class="tbl compact"><thead><tr><th>出荷番号</th><th>出荷日</th><th>分納回</th><th class="num">実出荷数</th><th>配送</th><th>追跡番号</th><th>納品明細</th></tr></thead><tbody>
              ${c.shipments.map((s, i) => `<tr><td class="mono">${s.shipNo}</td><td>${fmtDate(s.date)}</td><td>${i + 1}</td><td class="num">${num(s.qty)}</td><td>${esc(s.carrier)}</td><td class="mono">${esc(s.tracking)}</td>
              <td>${s.detailSent ? '<span class="badge s-done">送付済</span>' : '<span class="badge s-approve">未送付</span>'} <a class="small" href="#/doc/delivery/${c.id}/${s.shipNo}">明細を見る</a></td></tr>`).join('')}</tbody></table>` : ''}
          </section>` : ''}
        </div>
        <aside class="detail-side">
          <section class="card"><h2>次の対応</h2>
            ${S.isOpen(c) ? `<p>${ui.deptTag(owner)} ${esc(S.nextAction(c))}</p>` : `<p class="muted">${c.status === '完了' ? 'この案件は完了しています。' : 'この案件は終了しています。'}</p>`}
          </section>
          <section class="card"><h2>経緯の記録</h2>
            <p class="small muted">納期確認・承認・受発注のやり取りは、チャットやメールではなくここに残ります。</p>
            <ol class="timeline">${c.log.slice().reverse().map(l => `<li><div class="small muted">${esc(l.at)} ・ ${esc(l.by)}</div>${esc(l.text)}</li>`).join('')}</ol>
            <form id="memo" class="memo"><input name="text" placeholder="メモを残す（例：顧客に電話で確認済み）"><button class="btn ghost small">記録</button></form>
          </section>
        </aside>
      </div>`;

    ui.$('#memo', root).addEventListener('submit', e => { e.preventDefault(); const v = e.target.text.value.trim(); if (!v) return; A.updateCase(c, {}, 'メモ：' + v); ui.render(); });
    const ed = ui.$('#edit-case', root);
    if (ed) ed.addEventListener('click', () => ui.modal('案件の内容を編集', `<form id="ef">${V.caseForm(c)}<div class="modal-actions"><button type="button" class="btn ghost" data-close>キャンセル</button><button class="btn primary">保存</button></div></form>`,
      (m, close) => {
        ui.$('[name=customerCode]', m).disabled = true;
        ui.$('#ef', m).addEventListener('submit', e => {
          e.preventDefault(); const d = ui.formData(e.target); delete d.customerCode; d.qty = Number(d.qty);
          A.updateCase(c, d, '案件の内容を修正'); close(); ui.toast('保存しました'); ui.render();
        });
      }, { wide: true }));
    actionPanel(ui.$('#action', root), c);
  };

  /* ---------- 状況ごとの操作パネル ---------- */
  function actionPanel(el, c) {
    const t = S.totals(c);
    const head = (title, dept) => `<h2>${ui.deptTag(dept)} ${esc(title)}</h2>`;
    const guard = dept => { if (S.can(dept)) return true; el.innerHTML = head(S.nextAction(c), dept) + ui.denied(dept); return false; };

    switch (c.status) {
      case '受付':
        if (!guard('営業')) return;
        el.innerHTML = head('制作に納期確認を依頼', '営業') + `<p>内容を確認したら、制作に納期確認を依頼します。チャットでの問い合わせは不要です。</p>
          <div class="btn-row"><button class="btn primary" data-a="ask">納期確認を依頼する</button><button class="btn ghost" data-a="lost">見積終了（失注）</button></div>`;
        break;
      case '納期確認中':
        if (!guard('制作')) return;
        return dueCheckPanel(el, c);
      case '見積作成中':
        if (!guard('営業')) return;
        return quotePanel(el, c);
      case '承認待ち':
        if (!guard('経理')) return;
        el.innerHTML = head('値引きの承認', '経理') + approvalBox(c) + `<label class="field"><span>コメント（差し戻しのときは必須）</span><input id="ap-comment"></label>
          <div class="btn-row"><button class="btn primary" data-a="approve">承認する</button><button class="btn danger" data-a="reject">差し戻す</button></div>`;
        break;
      case '見積送付済':
        if (!guard('営業')) return;
        el.innerHTML = head(c.quote.expired ? '見積の有効期限が切れています' : '顧客の発注を待っています', '営業') +
          (c.quote.expired ? '<div class="notice warn">有効期限が切れたため、工程の仮押さえは解放されました。発注があれば納期を確認し直します。</div>' : `<p>有効期限 ${fmtDate(c.quote.validUntil)} まで工程の枠を仮押さえしています。顧客は顧客向けページから発注することもできます。</p>`) +
          `<div class="btn-row"><button class="btn primary" data-a="order">発注を受けて受注登録</button><button class="btn ghost" data-a="requote">見積を修正</button><button class="btn ghost" data-a="lost">失注（枠を解放）</button></div>`;
        break;
      case '受注済': case '製造中':
        if (c.splitRequested && !c.split) {
          if (!guard('営業')) return;
          return splitPanel(el, c);
        }
        if (!guard('制作')) return;
        return productionPanel(el, c);
      case '出荷待ち':
        if (!guard('出荷')) return;
        el.innerHTML = head('梱包・出荷登録', '出荷') + `<p>出荷できる数：<b>${num(t.shippable)}</b> 部${c.split ? `（分納：今回 ${num(c.split.firstQty)} 部の予定）` : ''}</p>
          <div class="btn-row"><a class="btn primary" href="#/shipping?case=${c.id}">出荷登録へ</a><a class="btn ghost" href="#/doc/label/${c.id}">配送ラベル</a></div>`;
        break;
      case '分納中': {
        const unsent = c.shipments.filter(s => !s.detailSent);
        const parts = [];
        if (S.can('営業') && unsent.length) parts.push(`<div class="sub-action">${ui.deptTag('営業')} 納品明細が未送付です（${unsent.map(s => s.shipNo).join(', ')}）。 <a class="btn primary small" href="#/details">納品明細へ</a></div>`);
        if (S.can('出荷') && t.shippable > 0) parts.push(`<div class="sub-action">${ui.deptTag('出荷')} 残数のうち ${num(t.shippable)} 部が出荷できます。 <a class="btn primary small" href="#/shipping?case=${c.id}">出荷登録へ</a></div>`);
        if (S.can('制作')) {
          // 分納の合意後に予約した「残数」の工程があるか（当初の工程とは区別する）
          const future = S.resOf(c.id).some(r => r.note === '分納の残数' && r.end >= today());
          parts.push(`<div class="sub-action">${ui.deptTag('制作')} 残り ${num(t.remaining)} 部（良品の不足 ${num(t.shortage)} 部）。${future ? '残数の製造は予約済みです。' : '<b>残数の製造がまだ予約されていません。</b>'}
            <div class="btn-row mt">${!future ? '<button class="btn primary small" data-a="remain">残数の製造を予約</button>' : ''}<a class="btn ghost small" href="#/production/${c.id}">実績を入力</a></div></div>`);
        }
        el.innerHTML = `<h2>分納中：残り ${num(t.remaining)} 部</h2>` + (parts.join('') || `<p>${ui.deptTag(S.nextOwner(c))} ${esc(S.nextAction(c))}</p>`);
        break;
      }
      case '出荷済':
        if (!guard('営業')) return;
        el.innerHTML = head('納品明細の送付', '営業') + `<p>全数の出荷が終わりました。顧客指定の書式で納品明細を送ると完了です。</p><a class="btn primary" href="#/details">納品明細へ</a>`;
        break;
      case '完了':
        el.innerHTML = `<h2>完了</h2><p>納品と明細の送付が終わりました。${S.can('営業') ? `同じ内容の再注文は「写して再見積」から作れます。` : ''}</p>`;
        break;
      case '失注':
        el.innerHTML = `<h2>失注</h2><p class="muted">工程の仮押さえは解放済みです。</p>`;
        break;
    }
    bind(el, c);
  }

  function bind(el, c) {
    const on = (a, fn) => { const b = ui.$(`[data-a="${a}"]`, el); if (b) b.addEventListener('click', fn); };
    on('ask', () => { A.requestDueCheck(c); ui.toast('制作に納期確認を依頼しました'); ui.render(); });
    on('lost', () => ui.confirm('失注にする', '工程の仮押さえを解放し、この案件を終了します。', reason => { A.markLost(c, reason); ui.toast('失注にしました'); ui.render(); }, { danger: true, okLabel: '失注にする', input: '理由' }));
    on('approve', () => { A.approve(c, ui.$('#ap-comment', el).value.trim()); ui.toast('承認しました。営業が見積を送付できます'); ui.render(); });
    on('reject', () => { const v = ui.$('#ap-comment', el).value.trim(); if (!v) { ui.toast('差し戻しの理由を入力してください', 'err'); ui.$('#ap-comment', el).focus(); return; } A.reject(c, v); ui.toast('差し戻しました'); ui.render(); });
    on('order', () => orderModal(c));
    on('requote', () => { A.updateCase(c, { status: '見積作成中' }, '送付済みの見積を修正'); ui.render(); });
    on('remain', () => remainModal(c));
  }

  /* ---------- 制作：納期確認と仮押さえ ---------- */
  function dueCheckPanel(el, c) {
    const steps = S.suggestSteps(c);
    el.innerHTML = `<h2>${ui.deptTag('制作')} 工程の空きを確認して納期を回答</h2>
      <p class="small">仕様から工程のたたき台を作りました。設備と日数を直すと、工程表の空きから最も早い予定を自動で探します。回答と同時に枠を<b>仮押さえ</b>するので、他の案件と重なりません。</p>
      <div class="two-col"><div id="steps"></div><div><label class="field"><span>開始できる最も早い日</span><input type="date" id="from" value="${addDays(today(), 1)}" min="${today()}"></label><div id="plan"></div></div></div>
      <label class="field"><span>営業へのメモ（任意）</span><input id="due-note" placeholder="例：用紙の入荷待ちで1日余裕を見ています"></label>
      <div class="btn-row"><button class="btn primary" id="answer">仮押さえして納期を回答</button></div>`;
    const ed = ui.stepEditor(ui.$('#steps', el), steps);
    let sched = null;
    const calc = () => { sched = S.planSchedule(ed.getSteps(), ui.$('#from', el).value || today(), c.id); ui.$('#plan', el).innerHTML = ui.planTable(sched, c.desiredDue); };
    ui.$('#steps', el).addEventListener('stepschange', calc); ui.$('#from', el).addEventListener('change', calc); calc();
    ui.$('#answer', el).addEventListener('click', () => {
      if (!sched || !sched.plan.length) { ui.toast('工程を1つ以上指定してください', 'err'); return; }
      A.answerDue(c, sched, ui.$('#due-note', el).value.trim()); ui.toast(`納期 ${fmtDate(sched.due)} を回答しました`); ui.render();
    });
  }

  /* ---------- 営業：見積作成 ---------- */
  function suggestLines(c) {
    const items = S.state.priceItems; const sheets = Math.ceil(c.qty / 1000) + 1;
    const find = re => items.find(p => re.test(p.name + ' ' + p.spec));
    const lines = [];
    const paper = items.find(p => p.category === '用紙' && c.paper && c.paper.includes(p.name));
    if (paper) lines.push([paper, paper.unit.includes('100') ? Math.ceil(c.qty / 100) : sheets]);
    if (/デジタル/.test(c.printSpec)) lines.push([find(/デジタル/), c.qty * (/両面/.test(c.printSpec) ? 2 : 1)]);
    else { lines.push([find(/CTP/), /両面/.test(c.printSpec) ? 8 : 4]); lines.push([find(/両面/.test(c.printSpec) ? /オフセット.*両面/ : /オフセット.*片面/), sheets]); }
    if (/中綴/.test(c.finishing)) lines.push([find(/中綴/), c.qty]);
    if (/折/.test(c.finishing)) lines.push([find(/^折り/), Math.ceil(c.qty / 1000)]);
    if (/PP/.test(c.finishing)) lines.push([find(/PP/), sheets]);
    if (/箔/.test(c.finishing)) lines.push([find(/箔押/), 1]);
    lines.push([find(/^断裁/), 1]);
    return lines.filter(([p]) => p).map(([p, qty]) => ({ code: p.code, name: p.name, spec: p.spec, qty, unit: p.unit, unitPrice: p.unitPrice }));
  }
  function quotePanel(el, c) {
    const prev = c.quote;
    const qt = prev ? JSON.parse(JSON.stringify(prev)) : { lines: suggestLines(c), discount: 0, taxRate: 10, validUntil: addDays(today(), 14), remarks: '', approval: { status: 'none' } };
    if (!qt.validUntil || qt.validUntil < today()) qt.validUntil = addDays(today(), 14);
    const ap = prev ? prev.approval : { status: 'none' };
    el.innerHTML = `<h2>${ui.deptTag('営業')} 見積を作成して送付</h2>
      ${ap.status === '差し戻し' ? `<div class="notice warn">経理から差し戻されました：「${esc(ap.comment)}」（${esc(ap.approver)}）</div>` : ''}
      ${ap.status === '承認' ? `<div class="notice ok">値引き ${yen(prev.discount)} は承認済みです（${esc(ap.approver)} ${fmtDate(ap.date)}）。値引額を変えると承認をやり直します。</div>` : ''}
      <p class="small">回答納期 <b>${fmtDate(c.answeredDue)}</b>${c.answeredDue > c.desiredDue && c.desiredDue ? '（希望納期より遅い代替納期）' : ''}。明細は単価表から選ぶと単価が入ります。${!prev ? '仕様から明細のたたき台を作りました。' : ''}</p>
      <div class="scroll-x"><table class="tbl compact quote-edit"><thead><tr><th>品目</th><th class="num">数量</th><th>単位</th><th class="num">単価（税抜）</th><th class="num">金額</th><th></th></tr></thead><tbody id="ql"></tbody></table></div>
      <button class="btn ghost small" id="add-line">＋ 明細を追加</button>
      <div class="form-grid mt">
        <label class="field"><span>値引額（税抜）</span><input type="number" min="0" id="discount" value="${qt.discount}"></label>
        <label class="field"><span>税率（%）</span><input type="number" min="0" id="tax" value="${qt.taxRate}"></label>
        <label class="field"><span>有効期限</span><input type="date" id="valid" value="${qt.validUntil}" min="${today()}"></label>
        <label class="field"><span>備考</span><input id="remarks" value="${esc(qt.remarks)}"></label>
      </div>
      <div class="totals big" id="qtotal"></div>
      <div class="btn-row" id="q-actions"></div>`;
    const opts = sel => S.state.priceItems.map(p => `<option value="${p.code}" ${p.code === sel ? 'selected' : ''}>${esc(p.code)} ${esc(p.name)} ${esc(p.spec)}</option>`).join('');
    const drawLines = () => {
      ui.$('#ql', el).innerHTML = qt.lines.map((l, i) => `<tr><td><select data-i="${i}" data-k="code"><option value="">選択</option>${opts(l.code)}</select></td>
        <td><input type="number" min="0" class="w-num" data-i="${i}" data-k="qty" value="${l.qty}"></td><td>${esc(l.unit)}</td>
        <td><input type="number" min="0" class="w-num" data-i="${i}" data-k="unitPrice" value="${l.unitPrice}"></td><td class="num">${yen(l.qty * l.unitPrice)}</td>
        <td><button class="icon-btn" data-del="${i}">×</button></td></tr>`).join('');
      ui.$$('[data-k]', el).forEach(inp => inp.addEventListener('change', () => {
        const l = qt.lines[inp.dataset.i];
        if (inp.dataset.k === 'code') { const p = S.priceItem(inp.value); if (p) Object.assign(l, { code: p.code, name: p.name, spec: p.spec, unit: p.unit, unitPrice: p.unitPrice }); }
        else l[inp.dataset.k] = Number(inp.value) || 0;
        drawLines();
      }));
      ui.$$('[data-del]', el).forEach(b => b.addEventListener('click', () => { qt.lines.splice(+b.dataset.del, 1); drawLines(); }));
      drawTotal();
    };
    const read = () => { qt.discount = Number(ui.$('#discount', el).value) || 0; qt.taxRate = Number(ui.$('#tax', el).value) || 0; qt.validUntil = ui.$('#valid', el).value; qt.remarks = ui.$('#remarks', el).value.trim(); };
    const drawTotal = () => {
      read(); const r = S.calcQuote(qt);
      ui.$('#qtotal', el).innerHTML = `小計 ${yen(r.subtotal)}${r.discount ? ` − 値引 ${yen(r.discount)}` : ''} ＝ 税抜 ${yen(r.net)} ／ 消費税 ${yen(r.tax)} ／ <b>税込 ${yen(r.total)}</b>`;
      const approved = ap.status === '承認' && Number(prev.discount) === qt.discount;
      const needApproval = qt.discount > 0 && !approved;
      ui.$('#q-actions', el).innerHTML = `<button class="btn ghost" data-q="save">下書き保存</button>` +
        (needApproval ? `<button class="btn primary" data-q="approval">値引きの承認を依頼</button><span class="small muted">値引きがあるため、送付の前に承認が必要です</span>`
          : `<button class="btn primary" data-q="send">見積書を発行して送付</button>`) + `<button class="btn ghost" data-q="lost">見積終了（失注）</button>`;
      ui.$$('[data-q]', el).forEach(b => b.addEventListener('click', () => act(b.dataset.q)));
    };
    const act = kind => {
      read();
      if (kind === 'lost') return ui.confirm('失注にする', '工程の仮押さえを解放し、この案件を終了します。', reason => { A.markLost(c, reason); ui.render(); }, { danger: true, okLabel: '失注にする', input: '理由' });
      qt.lines = qt.lines.filter(l => l.code);
      if (!qt.lines.length) { ui.toast('明細を1行以上入力してください', 'err'); return; }
      if (qt.discount > S.calcQuote(Object.assign({}, qt, { discount: 0 })).subtotal) { ui.toast('値引額が小計を超えています', 'err'); return; }
      A.saveQuote(c, { lines: qt.lines, discount: qt.discount, taxRate: qt.taxRate, validUntil: qt.validUntil, remarks: qt.remarks });
      if (kind === 'save') ui.toast('下書きを保存しました');
      if (kind === 'approval') { A.requestApproval(c); ui.toast('経理に承認を依頼しました'); }
      if (kind === 'send') { A.sendQuote(c); ui.toast('見積書を発行しました'); return ui.go('#/doc/quote/' + c.id); }
      ui.render();
    };
    ['#discount', '#tax', '#valid', '#remarks'].forEach(s => ui.$(s, el).addEventListener('input', drawTotal));
    ui.$('#add-line', el).addEventListener('click', () => { qt.lines.push({ code: '', name: '', spec: '', qty: 1, unit: '', unitPrice: 0 }); drawLines(); });
    drawLines();
  }

  function approvalBox(c) {
    const r = S.calcQuote(c.quote); const ap = c.quote.approval;
    const rate = r.subtotal ? (r.discount / r.subtotal * 100).toFixed(1) : 0;
    const past = S.casesOf(c.customerCode).filter(x => x.id !== c.id && x.quote && x.quote.discount > 0 && x.quote.approval.status === '承認');
    return `<div class="approval-box">${kv([
      ['見積番号', `<span class="mono">${esc(c.quoteNo)}</span> <a class="small" href="#/doc/quote/${c.id}">見積書を見る</a>`],
      ['顧客', esc(S.customer(c.customerCode).name)], ['小計', yen(r.subtotal)], ['値引額', `<b>${yen(r.discount)}</b>（小計の ${rate}%）`], ['税込合計', yen(r.total)],
      ['依頼', `${esc(ap.requestedBy || '')} ${esc(ap.requestedAt || '')}`], ['営業の備考', esc(c.quote.remarks)],
      ['この顧客の過去の値引き', past.length ? past.map(x => `${ui.caseLink(x)} ${yen(x.quote.discount)}`).join('、') : 'なし'],
    ])}</div>`;
  }
  V.approvalBox = approvalBox;

  /* ---------- 営業：受注登録 ---------- */
  function orderModal(c) {
    ui.modal('受注登録', `<form id="of">
      <p class="small">発注内容を見積時の内容と比べます。部数・仕様が違う場合は、制作と納期・金額を確認し直す（再見積）流れになります。</p>
      <div class="form-grid">
        <label class="field"><span>部数（見積時 ${num(c.qty)}）</span><input name="qty" type="number" min="1" value="${c.qty}"></label>
        <label class="field"><span>印刷仕様（見積時 ${esc(c.printSpec)}）</span><input name="printSpec" value="${esc(c.printSpec)}"></label>
        <label class="field"><span>用紙（見積時 ${esc(c.paper)}）</span><input name="paper" value="${esc(c.paper)}"></label>
        <label class="field"><span>加工・外注（見積時 ${esc(c.finishing)}）</span><input name="finishing" value="${esc(c.finishing)}"></label>
        <label class="field"><span>入稿データ名</span><input name="dataFile" value="${esc(c.dataFile)}" placeholder="例：xxx_入稿.pdf"></label>
        <label class="field"><span>納品先</span><input name="deliveryTo" value="${esc(c.deliveryTo)}"></label>
      </div>
      <div id="diff"></div>
      <div class="modal-actions"><button type="button" class="btn ghost" data-close>キャンセル</button><button class="btn primary" id="of-ok">受注を登録</button></div></form>`,
    (m, close) => {
      const f = ui.$('#of', m);
      const check = () => {
        const d = ui.formData(f); const diff = ['qty', 'printSpec', 'paper', 'finishing'].filter(k => String(d[k]) !== String(c[k]));
        const requote = diff.length > 0 || c.quote.expired;
        ui.$('#diff', m).innerHTML = c.quote.expired ? '<div class="notice warn">見積の有効期限が切れ、仮押さえが解放されています。制作に納期を確認し直します。</div>'
          : diff.length ? `<div class="notice warn">見積時と違う項目があります（${diff.map(k => ({ qty: '部数', printSpec: '印刷仕様', paper: '用紙', finishing: '加工' }[k])).join('・')}）。制作に納期を確認し直し、修正版の見積を顧客に提示します。</div>`
            : `<div class="notice ok">見積時と同じ内容です。仮押さえした工程を<b>確定</b>し、確定納期は ${fmtDate(c.answeredDue)} になります。</div>`;
        ui.$('#of-ok', m).textContent = requote ? '再見積へ進む' : '受注を登録';
        return { d, requote };
      };
      ui.$$('input', f).forEach(i => i.addEventListener('input', check)); check();
      f.addEventListener('submit', e => {
        e.preventDefault(); const { d, requote } = check(); d.qty = Number(d.qty);
        if (!requote && !d.dataFile) { ui.toast('入稿データ名を入力してください', 'err'); return; }
        A.registerOrder(c, d, requote); close(); ui.toast(requote ? '制作に納期の再確認を依頼しました' : `受注 ${c.orderNo} を登録しました`); ui.render();
      });
    });
  }
  V.orderModal = orderModal;

  /* ---------- 制作：製造（詳細画面からは入力画面へ誘導） ---------- */
  function productionPanel(el, c) {
    const t = S.totals(c);
    el.innerHTML = `<h2>${ui.deptTag('制作')} ${esc(S.nextAction(c))}</h2>
      <p>指示部数 ${num(c.qty)} 部のうち、良品 <b>${num(t.good)}</b> 部${t.good < c.qty ? `（あと ${num(c.qty - t.good)} 部）` : '。出荷する部数がそろいました。'}</p>
      ${ui.progress(t.good, c.qty)}
      <div class="btn-row mt"><a class="btn primary" href="#/production/${c.id}">製造実績を入力</a>${t.good >= c.qty ? '<button class="btn primary" data-a="handoff2">出荷へ引き渡す</button>' : ''}<a class="btn ghost" href="#/doc/workorder/${c.id}">作業指示書</a></div>`;
    const b = ui.$('[data-a=handoff2]', el);
    if (b) b.addEventListener('click', () => { A.handoff(c); ui.toast('出荷担当へ引き渡しました'); ui.render(); });
  }

  /* ---------- 営業：分納の合意 ---------- */
  function splitPanel(el, c) {
    const t = S.totals(c);
    el.innerHTML = `<h2>${ui.deptTag('営業')} 顧客と分納を調整</h2>
      <div class="notice warn">制作から相談：良品が ${num(t.good)} / ${num(c.qty)} 部で、確定納期 ${fmtDate(c.confirmedDue)} までに刷り直しが間に合いません。</div>
      <p class="small">顧客と「先に届ける部数」と「残りの納期」を合意したら登録してください。残りの部数は制作の製造予定につながります。</p>
      <form id="sf" class="form-grid"><label class="field"><span>先に届ける部数</span><input name="firstQty" type="number" min="1" max="${t.good}" value="${t.good}" required></label>
      <label class="field"><span>残りの納期</span><input name="nextDate" type="date" min="${today()}" value="${addDays(c.confirmedDue || today(), 5)}" required></label>
      <div class="span2"><button class="btn primary">分納の合意を登録</button></div></form>`;
    ui.$('#sf', el).addEventListener('submit', e => { e.preventDefault(); const d = ui.formData(e.target); A.agreeSplit(c, d.firstQty, d.nextDate); ui.toast('分納を登録しました。出荷担当が先行分を出荷できます'); ui.render(); });
  }

  /* ---------- 制作：残数の製造予約／刷り直し ---------- */
  function scheduleModal(c, title, note, onOk, compareDue, compareLabel) {
    const steps = S.suggestSteps(c);
    ui.modal(title, `<p class="small">${note}</p><div class="two-col"><div id="m-steps"></div><div><label class="field"><span>開始できる最も早い日</span><input type="date" id="m-from" value="${addDays(today(), 1)}" min="${today()}"></label><div id="m-plan"></div></div></div>
      <div class="modal-actions"><button class="btn ghost" data-close>キャンセル</button><button class="btn primary" id="m-ok">工程を予約</button></div>`,
    (m, close) => {
      const ed = ui.stepEditor(ui.$('#m-steps', m), steps); let sched = null;
      const calc = () => { sched = S.planSchedule(ed.getSteps(), ui.$('#m-from', m).value || today(), null); ui.$('#m-plan', m).innerHTML = ui.planTable(sched, compareDue, compareLabel); };
      ui.$('#m-steps', m).addEventListener('stepschange', calc); ui.$('#m-from', m).addEventListener('change', calc); calc();
      ui.$('#m-ok', m).addEventListener('click', () => { if (!sched || !sched.plan.length) return; onOk(sched); close(); ui.render(); });
    }, { wide: true });
  }
  function remainModal(c) {
    scheduleModal(c, '残数の製造を予約', `分納の残り ${num(S.totals(c).remaining)} 部を製造する工程を予約します。予約した予定が分納の次回予定日になります。`,
      sched => { A.scheduleRemaining(c, sched); ui.toast('残数の製造を予約しました'); }, c.split && c.split.nextDate, '顧客と合意した次回予定');
  }
  V.reworkModal = c => scheduleModal(c, '刷り直しの工程を予約', '工程表の空いている枠だけに予約するので、他の案件の予定は崩れません。確定納期に間に合うかを確認してください。',
    sched => { A.rework(c, sched); ui.toast('刷り直しの工程を予約しました'); }, c.confirmedDue, '確定納期');
})(window.PL);
