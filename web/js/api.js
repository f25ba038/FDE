// PrintLink — API 呼び出し（同一オリジンの /api/v1。Cookie セッション）
const BASE = '/api/v1';

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || `エラー（${status}）`);
    this.status = status;
    this.code = body?.code;
    this.details = body?.details;
  }
}

async function request(method, path, { query, body } = {}) {
  let url = BASE + path;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') qs.append(k, v);
    const s = qs.toString();
    if (s) url += '?' + s;
  }
  const headers = { 'X-Requested-With': 'PrintLink' };
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' });
  if (res.status === 204) return null;
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const err = new ApiError(res.status, typeof data === 'object' ? data : { message: data });
    if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new CustomEvent('pl:unauthorized'));
    throw err;
  }
  return data;
}

export const api = {
  get: (path, query) => request('GET', path, { query }),
  post: (path, body) => request('POST', path, { body: body ?? {} }),
  patch: (path, body) => request('PATCH', path, { body }),
  put: (path, body) => request('PUT', path, { body }),
  del: (path) => request('DELETE', path),
  /** PDF・CSV などのファイルを新しいタブで開く（GET。Cookie で認証） */
  fileUrl: (path, query) => BASE + path + (query ? '?' + new URLSearchParams(query) : ''),
};
