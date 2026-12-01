// Uçtan uca test yardımcıları (çalışan admin + gateway + worker gerektirir)
export const ADMIN = process.env.ADMIN_URL ?? 'http://127.0.0.1:3000';
export const API = process.env.API_URL ?? 'http://127.0.0.1:3001';

export class Session {
  constructor() { this.cookie = ''; }
  async req(method, path, body, extra = {}) {
    const headers = { 'x-mc-csrf': '1', ...(body ? { 'content-type': 'application/json' } : {}), ...(this.cookie ? { cookie: this.cookie } : {}), ...(extra.headers ?? {}) };
    const res = await fetch(ADMIN + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json, headers: res.headers };
  }
  get(p) { return this.req('GET', p); }
  post(p, b = {}) { return this.req('POST', p, b); }
  patch(p, b = {}) { return this.req('PATCH', p, b); }
  put(p, b = {}) { return this.req('PUT', p, b); }
  del(p) { return this.req('DELETE', p); }
  async login(email, password) {
    const r = await this.post('/api/auth/login', { email, password });
    if (r.status !== 200) throw new Error(`Giriş başarısız: ${r.status} ${JSON.stringify(r.json)}`);
    await this.post('/api/auth/sudo', { password });
    return r;
  }
}

export async function api(path, key, opts = {}) {
  const res = await fetch(API + path, { ...opts, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(opts.headers ?? {}) } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, headers: res.headers };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0, failed = 0;
const failures = [];
export function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; failures.push(name); console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}
export function summary(title) {
  console.log(`\n${title}: ${passed} başarılı, ${failed} başarısız`);
  if (failures.length) console.log('Başarısız:', failures.join(' | '));
  return failed === 0;
}

export async function waitFor(fn, timeoutMs = 15000, every = 250) {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) return null;
    await sleep(every);
  }
}
