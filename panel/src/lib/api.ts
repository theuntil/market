/** Panel API istemcisi: CSRF başlığı, hata çevirisi, "şifreni tekrar gir" (sudo) akışı ve otomatik tekrar. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public fields?: Record<string, string>) { super(message); }
}

type Handler = (err: ApiError) => void;
let onAuthError: Handler = () => {};
let sudoPrompt: (() => Promise<boolean>) | null = null;

export function setAuthErrorHandler(h: Handler) { onAuthError = h; }
export function setSudoPrompt(fn: () => Promise<boolean>) { sudoPrompt = fn; }

export interface ReqOpts { method?: string; body?: unknown; query?: Record<string, unknown>; signal?: AbortSignal; form?: FormData; noSudo?: boolean }

function qs(q?: Record<string, unknown>) {
  if (!q) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export async function api<T = any>(path: string, o: ReqOpts = {}): Promise<T> {
  const method = o.method ?? (o.body || o.form ? 'POST' : 'GET');
  const headers: Record<string, string> = { 'x-mc-csrf': '1', accept: 'application/json' };
  let body: BodyInit | undefined;
  if (o.form) body = o.form;
  else if (o.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(o.body); }
  let res: Response;
  try {
    res = await fetch(path + qs(o.query), { method, headers, body, credentials: 'same-origin', signal: o.signal });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK', 'Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.');
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (res.ok) return data as T;
  const err = new ApiError(res.status, data?.error?.code ?? 'HTTP', data?.error?.message ?? `İstek başarısız (HTTP ${res.status})`, data?.error?.fields);
  if (err.code === 'SUDO_REQUIRED' && sudoPrompt && !o.noSudo) {
    const ok = await sudoPrompt();
    if (ok) return api<T>(path, { ...o, noSudo: true });
    throw new ApiError(403, 'SUDO_CANCELLED', 'İşlem iptal edildi');
  }
  if (['UNAUTHENTICATED', 'MFA_REQUIRED', 'PASSWORD_CHANGE_REQUIRED', 'MFA_SETUP_REQUIRED'].includes(err.code)) onAuthError(err);
  throw err;
}

export const get = <T = any>(p: string, query?: Record<string, unknown>) => api<T>(p, { query });
export const post = <T = any>(p: string, body: unknown = {}) => api<T>(p, { method: 'POST', body });
export const patch = <T = any>(p: string, body: unknown = {}) => api<T>(p, { method: 'PATCH', body });
export const put = <T = any>(p: string, body: unknown = {}) => api<T>(p, { method: 'PUT', body });
export const del = <T = any>(p: string) => api<T>(p, { method: 'DELETE' });

export async function upload(file: File): Promise<{ url: string; key: string }> {
  const fd = new FormData();
  fd.append('file', file);
  return api('/api/uploads', { method: 'POST', form: fd });
}

/** İkili dosya indirme (yedekler): gerekirse şifre doğrulaması ister. */
export async function downloadFile(path: string, filename: string) {
  const go = () => fetch(path, { headers: { 'x-mc-csrf': '1' }, credentials: 'same-origin' });
  let res = await go();
  if (res.status === 403) {
    const j = await res.json().catch(() => null);
    if (j?.error?.code === 'SUDO_REQUIRED' && sudoPrompt) {
      if (!(await sudoPrompt())) return;
      res = await go();
    } else throw new ApiError(403, j?.error?.code ?? 'FORBIDDEN', j?.error?.message ?? 'Yetkiniz yok');
  }
  if (!res.ok) throw new ApiError(res.status, 'HTTP', `İndirilemedi (HTTP ${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
