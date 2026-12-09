// Cliente da API v1: mesmo domínio, cookie de sessão HttpOnly, cabeçalho anti-CSRF em todas as escritas.
export class ApiError extends Error {
  constructor(status, body) {
    super(body?.message || 'Ocorreu um erro. Tente novamente.');
    this.status = status; this.code = body?.error || 'error'; this.body = body || {};
  }
  /** Erros por campo devolvidos pela validação (zod). */
  get fields() { return Object.fromEntries((this.body.fields || []).map((f) => [f.path, f.message])); }
}

let reauthPrompt = null;   // definido pela app: pede a palavra-passe e devolve true se confirmada
let onSessionLost = null;
export function configureApi(o) { reauthPrompt = o.reauthPrompt; onSessionLost = o.onSessionLost; }

export async function api(method, url, body, opts = {}) {
  const headers = { accept: 'application/json' };
  if (method !== 'GET') headers['x-tx-request'] = '1';
  let payload;
  if (body instanceof Blob || body instanceof ArrayBuffer) { headers['content-type'] = 'application/octet-stream'; payload = body; }
  else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  Object.assign(headers, opts.headers || {});
  const res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin', cache: 'no-store' });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (res.ok) return data;
  const err = new ApiError(res.status, data);
  if (err.code === 'reauth_required' && reauthPrompt && !opts.retried) {
    if (await reauthPrompt()) return api(method, url, body, { ...opts, retried: true });
  }
  if ((err.code === 'unauthorized' || err.code === 'mfa_required') && onSessionLost && !opts.quiet) onSessionLost(err.code);
  throw err;
}

export const get = (u, o) => api('GET', u, undefined, o);
export const post = (u, b, o) => api('POST', u, b ?? {}, o);
export const put = (u, b, o) => api('PUT', u, b ?? {}, o);
export const patch = (u, b, o) => api('PATCH', u, b ?? {}, o);
export const del = (u, o) => api('DELETE', u, undefined, o);

/** Chave de idempotência por intenção do utilizador (reutilizada se o mesmo envio for repetido). */
export const idemKey = () => crypto.randomUUID();
