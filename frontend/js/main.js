/* PrintLink — 起動とルーティング */
(function (PL) {
  'use strict';
  const S = PL.store, ui = PL.ui, V = PL.views, { esc } = PL.h;

  S.load();

  ui.route('/dashboard', V.dashboard);
  ui.route('/cases', V.cases);
  ui.route('/case/:id', V.caseDetail);
  ui.route('/new', V.newCase);
  ui.route('/schedule', V.schedule);
  ui.route('/customers', V.customers);
  ui.route('/customer/:code', V.customer);
  ui.route('/prices', V.prices);
  ui.route('/templates', V.templates);
  ui.route('/due-check', V.dueCheck);
  ui.route('/production', V.production);
  ui.route('/production/:id', V.productionInput);
  ui.route('/approvals', V.approvals);
  ui.route('/billing', V.billing);
  ui.route('/shipping', V.shipping);
  ui.route('/details', V.details);
  ui.route('/doc/quote/:id', V.docQuote);
  ui.route('/doc/workorder/:id', V.docWorkorder);
  ui.route('/doc/label/:id', V.docLabel);
  ui.route('/doc/delivery/:id/:ship', V.docDelivery);
  ui.route('/portal', V.portal);
  ui.route('/portal/new', V.portalNew);
  ui.route('/portal/history', V.portalHistory);
  ui.route('/portal/case/:id', V.portalCase);

  // ログイン切り替え（デモ用。本番は認証と部署別の権限で制御する）
  const sel = ui.$('#role-select');
  const groups = [['社内', S.state.users.filter(u => u.dept !== '顧客')], ['顧客', S.state.users.filter(u => u.dept === '顧客')]];
  sel.innerHTML = groups.map(([g, us]) => `<optgroup label="${g}">${us.map(u => `<option value="${u.id}">${esc(u.name)}（${esc(u.dept === '管理' ? '全部署' : u.dept)}）</option>`).join('')}</optgroup>`).join('');
  sel.value = S.role().id;
  sel.addEventListener('change', () => { S.setRole(sel.value); ui.toast(`${S.role().name} に切り替えました`, 'info'); location.hash = '#/'; ui.render(); });

  ui.$('#reset-btn').addEventListener('click', () => ui.confirm('デモを初期化', 'このブラウザに保存した変更をすべて消し、サンプルデータに戻します。', () => { S.reset(); ui.toast('初期化しました'); location.hash = '#/'; ui.render(); }, { danger: true, okLabel: '初期化する' }));

  window.addEventListener('hashchange', ui.render);
  ui.render();
})(window.PL);
