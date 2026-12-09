// PrintLink — アプリの土台：ログイン・メニュー・ルーティング
// 画面は js/views/*.js が register() で登録する。ルートは '#/cases/:id' のような形。
import { api } from './api.js';
import { html, h, raw, esc, ROLE_LABEL, toast, errorText } from './ui.js';

const routes = [];
const menus = [];
export const state = { me: null };

/**
 * 画面を登録する。
 * @param {string} pattern 例 '/cases/:id'
 * @param {(ctx:{params:object, query:URLSearchParams, el:HTMLElement, me:object})=>Promise<void>|void} render
 */
export function register(pattern, render) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ re, keys, render });
}

/** メニュー項目を登録する。roles 省略で全社員（顧客以外） */
export function menu(label, path, { roles, group = '業務', order = 100 } = {}) {
  menus.push({ label, path, roles, group, order });
}

export const go = (path) => { location.hash = '#' + path; };
export const reload = () => render();

const VIEWS = ['dashboard', 'cases', 'caseDetail', 'production', 'shipping', 'billing', 'accounting', 'masters', 'portal'];

async function boot() {
  await Promise.all(VIEWS.map((v) => import(`./views/${v}.js`).catch((e) => console.error(`views/${v}.js`, e))));
  window.addEventListener('hashchange', render);
  window.addEventListener('pl:unauthorized', () => { state.me = null; render(); });
  try { state.me = await api.get('/auth/me'); } catch { state.me = null; }
  render();
}

function home(me) { return me.role === 'CUSTOMER' ? '/portal' : '/dashboard'; }

async function render() {
  const root = document.getElementById('app');
  if (!state.me) return renderLogin(root);
  const path = location.hash.replace(/^#/, '').split('?')[0] || '';
  const query = new URLSearchParams(location.hash.split('?')[1] || '');
  if (!path || path === '/') return go(home(state.me));
  root.innerHTML = layout(state.me, path);
  root.querySelector('#logout').onclick = async () => { await api.post('/auth/logout').catch(() => {}); state.me = null; go('/'); render(); };
  const el = root.querySelector('#main');
  // 固定パス（'/cases/new'）を ':id' 付きより優先する（views の読み込み順に左右されないように）
  const r = routes.map((rt) => ({ rt, m: path.match(rt.re) })).filter((x) => x.m)
    .sort((a, b) => a.rt.keys.length - b.rt.keys.length)[0];
  if (!r) { el.innerHTML = html`<h2>ページが見つかりません</h2><p>${path}</p>`; return; }
  const params = Object.fromEntries(r.rt.keys.map((k, i) => [k, decodeURIComponent(r.m[i + 1])]));
  try {
    await r.rt.render({ params, query, el, me: state.me });
  } catch (e) {
    console.error(e);
    el.innerHTML = html`<div class="error-box"><b>表示できませんでした</b><p>${errorText(e)}</p></div>`;
  }
}

function layout(me, path) {
  const visible = menus
    .filter((m) => (m.roles ? m.roles.includes(me.role) || (me.role === 'ADMIN' && !m.roles.includes('CUSTOMER')) : me.role !== 'CUSTOMER'))
    .sort((a, b) => a.order - b.order);
  const groups = [...new Set(visible.map((m) => m.group))];
  return html`<header class="top"><a class="brand" href="#/">PrintLink</a>
    <span class="who">${me.name}（${ROLE_LABEL[me.role] ?? me.role}${me.customerName ? '・' + me.customerName : ''}）</span>
    <button class="btn small" id="logout">ログアウト</button></header>
    <div class="body"><nav class="side">${groups.map((g) => h`<div class="grp">${g}</div>${visible.filter((m) => m.group === g).map((m) =>
      h`<a href="#${m.path}" class="${path === m.path || path.startsWith(m.path + '/') ? 'on' : ''}">${m.label}</a>`)}`)}</nav>
    <main id="main"><p class="loading">読み込み中…</p></main></div>`;
}

const DEMO_USERS = [
  ['sales@example.com', '営業'], ['production@example.com', '制作'], ['shipping@example.com', '出荷'],
  ['accounting@example.com', '経理'], ['admin@example.com', '管理者'], ['customer@example.com', '顧客'],
];

function renderLogin(root) {
  root.innerHTML = html`<div class="login"><form class="card" id="login">
    <h1>PrintLink</h1><p class="muted">印刷業務の案件管理システム</p>
    <label>メールアドレス<input name="email" type="email" required value="sales@example.com"></label>
    <label>パスワード<input name="password" type="password" required value="password123"></label>
    <button class="btn primary wide">ログイン</button>
    <div class="demo"><p class="muted">デモ用アカウント（パスワードはすべて password123）</p>
    ${DEMO_USERS.map(([e, l]) => h`<button type="button" class="btn small" data-email="${e}">${l}</button>`)}</div>
    <p class="muted small">API を直接試す画面：<a href="/docs">/docs</a>。初回アクセスはサーバー起動に 1 分ほどかかることがあります。</p>
  </form></div>`;
  const form = root.querySelector('#login');
  root.querySelectorAll('[data-email]').forEach((b) => { b.onclick = () => { form.email.value = b.dataset.email; form.requestSubmit(); }; });
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      state.me = await api.post('/auth/login', { email: form.email.value, password: form.password.value });
      go(home(state.me));
      render();
    } catch (e) { toast(errorText(e), 'error'); }
  };
}

boot();
export { esc, raw };
