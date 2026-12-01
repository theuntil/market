/** Türkçe biçimlendirme yardımcıları. */
const nfCache = new Map<string, Intl.NumberFormat>();
function nf(min: number, max: number, compact = false) {
  const k = `${min}|${max}|${compact}`;
  let f = nfCache.get(k);
  if (!f) { f = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: min, maximumFractionDigits: max, notation: compact ? 'compact' : 'standard' }); nfCache.set(k, f); }
  return f;
}

export function fmtNum(v: number | null | undefined, digits = 0): string {
  if (v == null || !Number.isFinite(v)) return '—';
  return nf(digits, digits).format(v);
}

export function fmtPrice(v: number | null | undefined, precision = 2): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const p = Math.max(0, Math.min(10, precision));
  return nf(p, p).format(v);
}

export function fmtCompact(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  if (Math.abs(v) < 10000) return nf(0, 0).format(v);
  return nf(0, 1, true).format(v);
}

export function fmtPct(v: number | null | undefined, digits = 2, sign = true): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const s = nf(digits, digits).format(Math.abs(v));
  return `${sign ? (v > 0 ? '+' : v < 0 ? '−' : '') : ''}%${s}`;
}

export function fmtBytes(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, n = v;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${nf(0, i ? 1 : 0).format(n)} ${u[i]}`;
}

const dtf = new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const dtfSec = new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const df = new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: 'short', year: 'numeric' });
const tf = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });

const toDate = (v: string | number | Date) => (v instanceof Date ? v : new Date(v));
export const fmtDateTime = (v?: string | number | Date | null) => (v ? dtf.format(toDate(v)) : '—');
export const fmtDateTimeSec = (v?: string | number | Date | null) => (v ? dtfSec.format(toDate(v)) : '—');
export const fmtDate = (v?: string | number | Date | null) => (v ? df.format(toDate(v)) : '—');
export const fmtTime = (v?: string | number | Date | null) => (v ? tf.format(toDate(v)) : '—');

/** "3 dk önce", "az önce", "2 gün önce" */
export function ago(v?: string | number | Date | null): string {
  if (!v) return '—';
  const ms = Date.now() - toDate(v).getTime();
  const future = ms < 0;
  const s = Math.abs(ms) / 1000;
  let out: string;
  if (s < 10) return future ? 'birazdan' : 'az önce';
  if (s < 60) out = `${Math.floor(s)} sn`;
  else if (s < 3600) out = `${Math.floor(s / 60)} dk`;
  else if (s < 86400) out = `${Math.floor(s / 3600)} sa`;
  else if (s < 86400 * 30) out = `${Math.floor(s / 86400)} gün`;
  else if (s < 86400 * 365) out = `${Math.floor(s / 86400 / 30)} ay`;
  else out = `${Math.floor(s / 86400 / 365)} yıl`;
  return future ? `${out} sonra` : `${out} önce`;
}

export function duration(sec: number): string {
  if (!Number.isFinite(sec)) return '—';
  if (sec < 60) return `${Math.round(sec)} sn`;
  if (sec < 3600) return `${Math.round(sec / 60)} dk`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} sa ${Math.round((sec % 3600) / 60)} dk`;
  return `${Math.floor(sec / 86400)} gün ${Math.floor((sec % 86400) / 3600)} sa`;
}

export function initials(name: string): string {
  const clean = name.replace(/\(.*?\)/g, ' ').trim() || name;
  const parts = clean.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!parts.length) return '?';
  const up1 = (c: string) => c.toLocaleUpperCase('tr-TR');
  const up2 = (c: string) => c.toUpperCase();
  if (parts.length === 1) {
    const w = parts[0];
    const caps = [...w].filter((c) => c !== c.toLowerCase());
    if (caps.length >= 2 && caps.length < w.length) return caps[0] + caps[1]; // TradingView → TV
    return up1(w[0]) + (w[1] ? up2(w[1]) : '');
  }
  return up1(parts[0][0]) + up2(parts[1][0]);
}

/** Metinden kararlı renk (logo yoksa monogram için). */
export function hashColor(s: string): string {
  const palette = ['#4e54ff', '#0a84ff', '#00a3a3', '#34a853', '#e2a000', '#ff6b35', '#e5446d', '#8e5cf7', '#5b6b7f', '#0f9d8a'];
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return palette[h % palette.length];
}

export function plural(n: number, word: string) { return `${fmtNum(n)} ${word}`; }

export const ASSET_CLASS_LABEL: Record<string, string> = {
  crypto: 'Kripto', forex: 'Döviz', metal: 'Değerli metal', stock: 'Hisse', bist: 'Borsa İstanbul', index: 'Endeks', commodity: 'Emtia',
  etf: 'ETF', fund: 'Fon', bond: 'Tahvil/Faiz', futures: 'Vadeli', macro: 'Makro veri', other: 'Diğer',
};

/** Veriden gelen bağlantılar için: yalnızca http(s) adresleri bağlantı olur (javascript: vb. engellenir). */
export function safeHref(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : undefined;
  } catch { return undefined; }
}
