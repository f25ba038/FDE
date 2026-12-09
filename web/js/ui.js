// PrintLink — 画面の共通部品
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const yen = (n) => (n === null || n === undefined ? '—' : '¥' + Math.round(n).toLocaleString('ja-JP'));
export const num = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('ja-JP'));
export const date = (s) => (s ? String(s).slice(0, 10) : '—');
export const dateTime = (s) => (s ? new Date(s).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' }) : '—');
export const today = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
export const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** タグ付きテンプレートで HTML を作る。${} の値はエスケープ。生 HTML は raw() で包む */
export function html(strings, ...vals) {
  return strings.reduce((out, s, i) => out + s + (i < vals.length ? toHtml(vals[i]) : ''), '');
}
const RAW = Symbol('raw');
export const raw = (s) => ({ [RAW]: String(s) });
function toHtml(v) {
  if (v === null || v === undefined || v === false) return '';
  if (Array.isArray(v)) return v.map(toHtml).join('');
  if (typeof v === 'object' && RAW in v) return v[RAW];
  return esc(v);
}
/** html`` の結果を他の html`` に埋め込むときに使う */
export const h = (strings, ...vals) => raw(html(strings, ...vals));

export const ROLE_LABEL = { ADMIN: '管理者', SALES: '営業', PRODUCTION: '制作', ACCOUNTING: '経理', SHIPPING: '出荷', CUSTOMER: '顧客' };

export const CASE_STATUS = {
  RECEIVED: '受付', QUOTING: '見積中', ORDERED: '受注済', IN_PRODUCTION: '製造中', PARTIALLY_SHIPPED: '分納中',
  SHIPPED: '出荷済', INVOICED: '請求済', COMPLETED: '完了', LOST: '失注', CANCELLED: '取消',
};
/** ステータスのバッジ。未知のコードはそのまま表示 */
export const badge = (code, map = CASE_STATUS) => h`<span class="badge st-${code}">${map[code] ?? code}</span>`;

export function toast(msg, kind = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? 6000 : 3000);
}

/** API エラーを利用者向けの文に */
export function errorText(e) {
  const d = (e.details || []).map((x) => x.message || x.reason).filter(Boolean);
  return [e.message, ...d.filter((m) => m !== e.message)].join(' / ');
}

/** ボタン等の処理を包む：二重押し防止・成功トースト・エラートースト */
export async function run(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(okMsg);
    return r;
  } catch (e) {
    toast(errorText(e), 'error');
    throw e;
  }
}

/** フォームの値をオブジェクトに（data-type="number" は数値、空文字は undefined） */
export function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') { o[el.name] = el.checked; continue; }
    let v = el.value;
    if (v === '') continue;
    if (el.dataset.type === 'number' || el.type === 'number') v = Number(v);
    o[el.name] = v;
  }
  return o;
}

/** 簡易モーダル。content は HTML 文字列。onSubmit(form) が true 以外を返す／例外で閉じない */
export function modal(title, content, onSubmit, submitLabel = '保存') {
  const wrap = document.createElement('div');
  wrap.className = 'modal-bg';
  wrap.innerHTML = html`<form class="modal"><h3>${title}</h3><div class="modal-body">${raw(content)}</div>
    <div class="actions"><button type="button" class="btn" data-close>キャンセル</button>
    ${onSubmit ? h`<button class="btn primary">${submitLabel}</button>` : ''}</div></form>`;
  const close = () => wrap.remove();
  wrap.querySelector('[data-close]').onclick = close;
  wrap.querySelector('form').onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = ev.submitter; if (btn) btn.disabled = true;
    try { await onSubmit(ev.target); close(); } catch { /* toast 済み */ } finally { if (btn) btn.disabled = false; }
  };
  document.body.appendChild(wrap);
  wrap.querySelector('input,select,textarea')?.focus();
  return wrap;
}

/** 表。cols: [{label, get:(row)=>値 or h``, cls}] */
export function table(rows, cols, empty = 'データがありません') {
  if (!rows || rows.length === 0) return h`<p class="empty">${empty}</p>`;
  return h`<table class="tbl"><thead><tr>${cols.map((c) => h`<th class="${c.cls || ''}">${c.label}</th>`)}</tr></thead>
  <tbody>${rows.map((r) => h`<tr>${cols.map((c) => h`<td class="${c.cls || ''}">${c.get(r)}</td>`)}</tr>`)}</tbody></table>`;
}

/** select の option 群 */
export const options = (list, value, getV = (x) => x.id, getL = (x) => x.name) =>
  list.map((x) => h`<option value="${getV(x)}" ${String(getV(x)) === String(value) ? raw('selected') : ''}>${getL(x)}</option>`);
