/** Çözünürlükler, zaman dilimleri ve piyasa seansları. */
export type BaseRes = '1m' | '1h' | '1d';

export interface ResolutionInfo {
  id: string;
  label: string;
  base: BaseRes;
  /** Ana çözünürlükten kaç birim (dakika/saat/gün) birleştirilecek; hafta/ay için özel. */
  step: number;
  kind: 'minute' | 'hour' | 'day' | 'week' | 'month';
  seconds: number;
}

export const RESOLUTIONS: ResolutionInfo[] = [
  { id: '1m', label: '1 dk', base: '1m', step: 1, kind: 'minute', seconds: 60 },
  { id: '3m', label: '3 dk', base: '1m', step: 3, kind: 'minute', seconds: 180 },
  { id: '5m', label: '5 dk', base: '1m', step: 5, kind: 'minute', seconds: 300 },
  { id: '15m', label: '15 dk', base: '1m', step: 15, kind: 'minute', seconds: 900 },
  { id: '30m', label: '30 dk', base: '1m', step: 30, kind: 'minute', seconds: 1800 },
  { id: '45m', label: '45 dk', base: '1m', step: 45, kind: 'minute', seconds: 2700 },
  { id: '1h', label: '1 sa', base: '1h', step: 1, kind: 'hour', seconds: 3600 },
  { id: '2h', label: '2 sa', base: '1h', step: 2, kind: 'hour', seconds: 7200 },
  { id: '3h', label: '3 sa', base: '1h', step: 3, kind: 'hour', seconds: 10800 },
  { id: '4h', label: '4 sa', base: '1h', step: 4, kind: 'hour', seconds: 14400 },
  { id: '1d', label: '1 gün', base: '1d', step: 1, kind: 'day', seconds: 86400 },
  { id: '1w', label: '1 hafta', base: '1d', step: 7, kind: 'week', seconds: 604800 },
  { id: '1M', label: '1 ay', base: '1d', step: 30, kind: 'month', seconds: 2592000 },
];
const byId = new Map(RESOLUTIONS.map((r) => [r.id, r]));

/** TradingView UDF çözünürlüklerini ve yaygın yazımları kendi kimliklerimize çevirir. */
export function parseResolution(input: string | undefined | null): ResolutionInfo | null {
  if (!input) return null;
  const s = String(input).trim();
  if (byId.has(s)) return byId.get(s)!;
  const map: Record<string, string> = {
    '1': '1m', '3': '3m', '5': '5m', '15': '15m', '30': '30m', '45': '45m', '60': '1h', '120': '2h', '180': '3h', '240': '4h',
    D: '1d', '1D': '1d', d: '1d', W: '1w', '1W': '1w', w: '1w', M: '1M', '1M': '1M', '1mo': '1M', '1min': '1m', '5min': '5m', '15min': '15m',
    '1H': '1h', '4H': '4h', '1day': '1d', '1week': '1w', '1month': '1M',
  };
  const id = map[s];
  return id ? byId.get(id)! : null;
}

export const UDF_RESOLUTIONS = ['1', '3', '5', '15', '30', '45', '60', '120', '180', '240', '1D', '1W', '1M'];

export function tableFor(base: BaseRes) {
  return base === '1m' ? 'candles_1m' : base === '1h' ? 'candles_1h' : 'candles_1d';
}

export function floorTo(ms: number, base: BaseRes, tz = 'UTC'): number {
  if (base === '1m') return Math.floor(ms / 60000) * 60000;
  if (base === '1h') return Math.floor(ms / 3600000) * 3600000;
  return startOfDay(ms, tz);
}

// ---- Zaman dilimi yardımcıları ------------------------------------------------
const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
    } catch {
      f = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
    }
    fmtCache.set(tz, f);
  }
  return f;
}

const WD: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export function zonedParts(ms: number, tz: string) {
  const parts = fmt(tz).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '0';
  return {
    year: +get('year'), month: +get('month'), day: +get('day'),
    hour: +get('hour') % 24, minute: +get('minute'), second: +get('second'),
    weekday: WD[get('weekday')] ?? 1,
  };
}

/** Verilen andaki saat dilimi farkı (ms). */
export function tzOffset(ms: number, tz: string): number {
  if (tz === 'UTC') return 0;
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Verilen saat dilimindeki günün başlangıcı (UTC ms). */
export function startOfDay(ms: number, tz = 'UTC'): number {
  if (tz === 'UTC') return Math.floor(ms / 86400000) * 86400000;
  const p = zonedParts(ms, tz);
  const guess = Date.UTC(p.year, p.month - 1, p.day);
  return guess - tzOffset(guess, tz);
}

// ---- Seanslar ------------------------------------------------------------------
/**
 * Seans biçimi: "24x7" ya da virgülle ayrılmış "günler@SS:DD-SS:DD" parçaları.
 * Günler 1=Pzt ... 7=Paz. Örnek BIST: "12345@10:00-18:10" (Europe/Istanbul).
 */
interface Segment { days: Set<number>; from: number; to: number }
const sessionCache = new Map<string, Segment[] | 'always'>();

export function parseSession(spec: string | null | undefined): Segment[] | 'always' {
  const s = (spec ?? '24x7').trim();
  const hit = sessionCache.get(s);
  if (hit) return hit;
  let out: Segment[] | 'always';
  if (!s || s === '24x7') out = 'always';
  else {
    out = [];
    for (const part of s.split(',')) {
      const m = part.trim().match(/^([1-7]+)@(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/);
      if (!m) continue;
      out.push({ days: new Set(m[1].split('').map(Number)), from: +m[2] * 60 + +m[3], to: +m[4] * 60 + +m[5] });
    }
    if (!out.length) out = 'always';
  }
  sessionCache.set(s, out);
  return out;
}

export function isValidSession(spec: string): boolean {
  if (spec.trim() === '24x7') return true;
  return spec.split(',').every((p) => /^([1-7]+)@(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.test(p.trim()));
}

export function isSessionOpen(spec: string | null | undefined, tz: string, ms = Date.now()): boolean {
  const segs = parseSession(spec);
  if (segs === 'always') return true;
  const p = zonedParts(ms, tz);
  const minute = p.hour * 60 + p.minute;
  return segs.some((sg) => sg.days.has(p.weekday) && minute >= sg.from && minute < sg.to);
}

/** Seans son kapanışından bu yana geçen süre bilinmiyorsa basitçe: kapalıysa bayatlık alarmı yok. */
export function toUnixSeconds(ms: number) { return Math.floor(ms / 1000); }

export function parseTimeInput(v: unknown): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v < 1e11 ? v * 1000 : v;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) { const n = Number(s); return n < 1e11 ? n * 1000 : n; }
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}
