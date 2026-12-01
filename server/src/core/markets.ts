/**
 * Piyasa takvimi: borsa ve piyasaların seansları, tatilleri ve anlık durumu
 * (açık, kapalı, açılış/kapanış seansı, öğle arası, tatil).
 *
 * - Tatiller kurallarla üretilir: ABD (NYSE/Nasdaq), İngiltere (LSE), Almanya (Xetra), Euronext,
 *   Japonya (TSE) ve Türkiye'nin sabit tatilleri. Dini bayramlar Diyanet takviminden tablo olarak gelir.
 * - Panelden eklenen özel günler (kapalı / erken kapanış / açık) yerleşik kuralların üzerine yazar.
 * - Tüm saatler piyasanın kendi saat diliminde tanımlıdır; yaz saati geçişleri otomatik hesaplanır.
 */
import { tzOffset, zonedParts, parseSession } from './time';

export type MarketStatus = 'open' | 'pre' | 'post' | 'break' | 'closed' | 'holiday';
export type PhaseKind = 'regular' | 'pre' | 'post';
/** Yerel saatle seans fazı (dakika, 0-1440) */
export interface Phase { kind: PhaseKind; from: number; to: number }
export interface Holiday { day: string; kind: 'closed' | 'early'; close?: string; name: string; custom?: boolean }
export interface CustomHoliday { market: string; day: string; kind: 'closed' | 'early' | 'open'; close_time: string | null; name: string }

export interface MarketDef {
  id: string;
  name: string;
  short: string;
  country: string;
  tz: string;
  kind: 'exchange' | 'otc' | 'crypto' | 'reference' | 'custom';
  always?: boolean;
  /** 1=Pazartesi ... 7=Pazar */
  week: Partial<Record<number, Phase[]>>;
  /** Yarım gün (arife, erken kapanış) seansları */
  half?: Phase[];
  holidays?: (year: number) => Holiday[];
  labels?: { pre?: string; post?: string; break?: string };
  note?: string;
  /** Tatil verisi kurallarla eksiksiz üretilemiyorsa uyarı için */
  holidayCoverage?: 'rules' | 'table' | 'none';
  sort: number;
}

export interface MarketState {
  id: string;
  status: MarketStatus;
  /** Normal seans açık mı */
  open: boolean;
  label: string;
  /** Bir sonraki normal seans başlangıcı (ms) */
  nextOpen: number | null;
  /** Açıksa bu seansın, kapalıysa bir sonraki seansın bitişi (ms) */
  nextClose: number | null;
  /** Durumun değişeceği ilk an (ms) */
  changeAt: number | null;
  holiday: Holiday | null;
}

const DAY = 86_400_000;
const MIN = 60_000;

// ---- Tarih yardımcıları (takvim günleri UTC gece yarısı ms olarak tutulur) --------------------
const civil = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);
export const fmtDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const weekday = (ms: number) => { const w = new Date(ms).getUTCDay(); return w === 0 ? 7 : w; };
const addDays = (ms: number, n: number) => ms + n * DAY;
const isWeekendDay = (day: string) => weekday(Date.parse(day)) >= 6;
export const hm = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + (m || 0); };
const pad = (n: number) => String(n).padStart(2, '0');
export const fmtHm = (min: number) => `${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`;

function nthWeekday(y: number, m: number, wd: number, n: number) {
  const first = civil(y, m, 1);
  return addDays(first, ((wd - weekday(first) + 7) % 7) + (n - 1) * 7);
}
function lastWeekday(y: number, m: number, wd: number) {
  const last = civil(y, m + 1, 0);
  return addDays(last, -((weekday(last) - wd + 7) % 7));
}
/** Paskalya Pazarı (Gregoryen, anonim algoritma) */
export function easter(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return civil(y, month, day);
}
/** Saat dilimindeki takvim günü (UTC gece yarısı ms) */
export function civilDayOf(ms: number, tz: string) {
  const p = zonedParts(ms, tz);
  return civil(p.year, p.month, p.day);
}
/** Yerel tarih + dakika → UTC ms (yaz saati dahil) */
export function localToUtc(dayMs: number, minutes: number, tz: string) {
  const wall = dayMs + minutes * MIN;
  if (tz === 'UTC') return wall;
  let t = wall - tzOffset(wall, tz);
  t = wall - tzOffset(t, tz);
  return t;
}

// ---- Tatil kuralları ---------------------------------------------------------------------------
const H = (ms: number, name: string, kind: 'closed' | 'early' = 'closed', close?: string): Holiday => ({ day: fmtDay(ms), kind, name, ...(close ? { close } : {}) });

function usHolidays(y: number): Holiday[] {
  const out: Holiday[] = [];
  const observed = (ms: number, name: string) => {
    const w = weekday(ms);
    if (w === 6) out.push(H(addDays(ms, -1), `${name} (gözlenen)`));
    else if (w === 7) out.push(H(addDays(ms, 1), `${name} (gözlenen)`));
    else out.push(H(ms, name));
  };
  const ny = civil(y, 1, 1);
  if (weekday(ny) === 7) out.push(H(addDays(ny, 1), 'Yılbaşı (gözlenen)'));
  else if (weekday(ny) !== 6) out.push(H(ny, 'Yılbaşı'));
  out.push(H(nthWeekday(y, 1, 1, 3), 'Martin Luther King Günü'));
  out.push(H(nthWeekday(y, 2, 1, 3), 'Başkanlar Günü'));
  out.push(H(addDays(easter(y), -2), 'Kutsal Cuma'));
  out.push(H(lastWeekday(y, 5, 1), 'Anma Günü'));
  if (y >= 2022) observed(civil(y, 6, 19), 'Juneteenth');
  observed(civil(y, 7, 4), 'Bağımsızlık Günü');
  out.push(H(nthWeekday(y, 9, 1, 1), 'İşçi Bayramı'));
  const thanks = nthWeekday(y, 11, 4, 4);
  out.push(H(thanks, 'Şükran Günü'));
  observed(civil(y, 12, 25), 'Noel');
  const closed = new Set(out.map((h) => h.day));
  const early = (ms: number, name: string) => { if (weekday(ms) <= 5 && !closed.has(fmtDay(ms))) out.push(H(ms, name, 'early', '13:00')); };
  early(addDays(thanks, 1), 'Şükran Günü sonrası (erken kapanış)');
  early(civil(y, 12, 24), 'Noel arifesi (erken kapanış)');
  const j4 = weekday(civil(y, 7, 4));
  if (j4 >= 2 && j4 <= 5) early(civil(y, 7, 3), 'Bağımsızlık Günü öncesi (erken kapanış)');
  return out;
}

function ukHolidays(y: number): Holiday[] {
  const out: Holiday[] = [];
  const ny = civil(y, 1, 1);
  const nw = weekday(ny);
  out.push(H(nw === 6 ? addDays(ny, 2) : nw === 7 ? addDays(ny, 1) : ny, nw >= 6 ? 'Yılbaşı (gözlenen)' : 'Yılbaşı'));
  const e = easter(y);
  out.push(H(addDays(e, -2), 'Kutsal Cuma'), H(addDays(e, 1), 'Paskalya Pazartesisi'));
  out.push(H(nthWeekday(y, 5, 1, 1), 'Mayıs tatili'), H(lastWeekday(y, 5, 1), 'Bahar tatili'), H(lastWeekday(y, 8, 1), 'Yaz tatili'));
  const c = civil(y, 12, 25);
  const cw = weekday(c);
  if (cw === 5) out.push(H(c, 'Noel'), H(addDays(c, 3), 'Boxing Day (gözlenen)'));
  else if (cw === 6) out.push(H(addDays(c, 2), 'Noel (gözlenen)'), H(addDays(c, 3), 'Boxing Day (gözlenen)'));
  else if (cw === 7) out.push(H(addDays(c, 1), 'Boxing Day'), H(addDays(c, 2), 'Noel (gözlenen)'));
  else out.push(H(c, 'Noel'), H(addDays(c, 1), 'Boxing Day'));
  const closed = new Set(out.map((h) => h.day));
  for (const [d, name] of [[civil(y, 12, 24), 'Noel arifesi (erken kapanış)'], [civil(y, 12, 31), 'Yılbaşı arifesi (erken kapanış)']] as const) {
    if (weekday(d) <= 5 && !closed.has(fmtDay(d))) out.push(H(d, name, 'early', '12:30'));
  }
  return out;
}

function xetraHolidays(y: number): Holiday[] {
  const e = easter(y);
  return [H(civil(y, 1, 1), 'Yılbaşı'), H(addDays(e, -2), 'Kutsal Cuma'), H(addDays(e, 1), 'Paskalya Pazartesisi'), H(civil(y, 5, 1), 'Emek Günü'),
    H(civil(y, 12, 24), 'Noel arifesi'), H(civil(y, 12, 25), 'Noel'), H(civil(y, 12, 26), 'Noel 2. gün'), H(civil(y, 12, 31), 'Yılbaşı arifesi')].filter((h) => !isWeekendDay(h.day));
}

function euronextHolidays(y: number): Holiday[] {
  const e = easter(y);
  const out = [H(civil(y, 1, 1), 'Yılbaşı'), H(addDays(e, -2), 'Kutsal Cuma'), H(addDays(e, 1), 'Paskalya Pazartesisi'), H(civil(y, 5, 1), 'Emek Günü'),
    H(civil(y, 12, 25), 'Noel'), H(civil(y, 12, 26), 'Noel 2. gün')].filter((h) => !isWeekendDay(h.day));
  for (const [d, name] of [[civil(y, 12, 24), 'Noel arifesi (erken kapanış)'], [civil(y, 12, 31), 'Yılbaşı arifesi (erken kapanış)']] as const) {
    if (weekday(d) <= 5) out.push(H(d, name, 'early', '14:05'));
  }
  return out;
}

/** Japonya ulusal tatilleri + borsa tatilleri (1-3 Ocak, 31 Aralık), telafi ve halk tatili kurallarıyla. */
function jpHolidays(y: number): Holiday[] {
  const nat = new Map<string, string>();
  const add = (ms: number, name: string) => nat.set(fmtDay(ms), name);
  add(civil(y, 1, 1), 'Yılbaşı');
  add(nthWeekday(y, 1, 1, 2), 'Reşit Olma Günü');
  add(civil(y, 2, 11), 'Ulusal Kuruluş Günü');
  if (y >= 2020) add(civil(y, 2, 23), 'İmparatorun Doğum Günü');
  const k = y - 1980;
  const leap = Math.floor(k / 4);
  add(civil(y, 3, Math.floor(20.8431 + 0.242194 * k - leap)), 'İlkbahar Ekinoksu');
  add(civil(y, 4, 29), 'Şova Günü');
  add(civil(y, 5, 3), 'Anayasa Günü');
  add(civil(y, 5, 4), 'Yeşillik Günü');
  add(civil(y, 5, 5), 'Çocuk Bayramı');
  add(nthWeekday(y, 7, 1, 3), 'Deniz Günü');
  if (y >= 2016) add(civil(y, 8, 11), 'Dağ Günü');
  add(nthWeekday(y, 9, 1, 3), 'Yaşlılara Saygı Günü');
  add(civil(y, 9, Math.floor(23.2488 + 0.242194 * k - leap)), 'Sonbahar Ekinoksu');
  add(nthWeekday(y, 10, 1, 2), 'Spor Günü');
  add(civil(y, 11, 3), 'Kültür Günü');
  add(civil(y, 11, 23), 'Emek ve Şükran Günü');
  // Telafi tatili: pazara denk gelen ulusal tatilden sonraki ilk tatil olmayan gün
  for (const [d] of [...nat]) {
    let ms = Date.parse(d);
    if (weekday(ms) !== 7) continue;
    do ms = addDays(ms, 1); while (nat.has(fmtDay(ms)));
    nat.set(fmtDay(ms), 'Telafi tatili');
  }
  // Halk tatili: iki ulusal tatil arasında kalan gün
  for (const d of [...nat.keys()].sort()) {
    const ms = Date.parse(d);
    const mid = fmtDay(addDays(ms, 1));
    if (nat.has(fmtDay(addDays(ms, 2))) && !nat.has(mid) && weekday(addDays(ms, 1)) !== 7) nat.set(mid, 'Ulusal tatil');
  }
  for (const d of [civil(y, 1, 2), civil(y, 1, 3)]) if (!nat.has(fmtDay(d))) add(d, 'Yeni yıl tatili');
  add(civil(y, 12, 31), 'Yıl sonu tatili');
  return [...nat].filter(([d]) => !isWeekendDay(d)).map(([day, name]) => ({ day, kind: 'closed' as const, name }));
}

/** Diyanet takvimi: arife (yarım gün) ve bayram günleri. Yeni yıllar panelden de eklenebilir. */
const TR_RELIGIOUS: Record<number, { name: string; arife: string; days: string[] }[]> = {
  2025: [
    { name: 'Ramazan Bayramı', arife: '2025-03-29', days: ['2025-03-30', '2025-03-31', '2025-04-01'] },
    { name: 'Kurban Bayramı', arife: '2025-06-05', days: ['2025-06-06', '2025-06-07', '2025-06-08', '2025-06-09'] },
  ],
  2026: [
    { name: 'Ramazan Bayramı', arife: '2026-03-19', days: ['2026-03-20', '2026-03-21', '2026-03-22'] },
    { name: 'Kurban Bayramı', arife: '2026-05-26', days: ['2026-05-27', '2026-05-28', '2026-05-29', '2026-05-30'] },
  ],
  2027: [
    { name: 'Ramazan Bayramı', arife: '2027-03-08', days: ['2027-03-09', '2027-03-10', '2027-03-11'] },
    { name: 'Kurban Bayramı', arife: '2027-05-15', days: ['2027-05-16', '2027-05-17', '2027-05-18', '2027-05-19'] },
  ],
};
export const TR_RELIGIOUS_YEARS = Object.keys(TR_RELIGIOUS).map(Number);

function trHolidays(y: number, halfClose = '12:40'): Holiday[] {
  const out = [
    H(civil(y, 1, 1), 'Yılbaşı'), H(civil(y, 4, 23), 'Ulusal Egemenlik ve Çocuk Bayramı'), H(civil(y, 5, 1), 'Emek ve Dayanışma Günü'),
    H(civil(y, 5, 19), "Atatürk'ü Anma, Gençlik ve Spor Bayramı"), H(civil(y, 7, 15), 'Demokrasi ve Millî Birlik Günü'), H(civil(y, 8, 30), 'Zafer Bayramı'),
    H(civil(y, 10, 28), 'Cumhuriyet Bayramı arifesi (yarım gün)', 'early', halfClose), H(civil(y, 10, 29), 'Cumhuriyet Bayramı'),
  ];
  for (const r of TR_RELIGIOUS[y] ?? []) {
    out.push(H(Date.parse(r.arife), `${r.name} arifesi (yarım gün)`, 'early', halfClose));
    r.days.forEach((d, i) => out.push(H(Date.parse(d), `${r.name} ${i + 1}. gün`)));
  }
  return out.filter((h) => !isWeekendDay(h.day));
}

const fxHolidays = (y: number): Holiday[] => [H(civil(y, 1, 1), 'Yılbaşı'), H(civil(y, 12, 25), 'Noel')].filter((h) => !isWeekendDay(h.day));
const commodityHolidays = (y: number): Holiday[] => [H(civil(y, 1, 1), 'Yılbaşı'), H(addDays(easter(y), -2), 'Kutsal Cuma'), H(civil(y, 12, 25), 'Noel')].filter((h) => !isWeekendDay(h.day));

// ---- Piyasa tanımları --------------------------------------------------------------------------
const P = (kind: PhaseKind, from: string, to: string): Phase => ({ kind, from: hm(from), to: hm(to) });
const W = (days: number[], phases: Phase[]) => Object.fromEntries(days.map((d) => [d, phases])) as Partial<Record<number, Phase[]>>;
const WD = [1, 2, 3, 4, 5];
const ALL = [P('regular', '00:00', '24:00')];
const usWeek = W(WD, [P('pre', '04:00', '09:30'), P('regular', '09:30', '16:00'), P('post', '16:00', '20:00')]);
const usHalf = [P('pre', '04:00', '09:30'), P('regular', '09:30', '13:00'), P('post', '13:00', '17:00')];

export const MARKETS: MarketDef[] = [
  {
    id: 'BIST', name: 'Borsa İstanbul', short: 'BIST', country: 'TR', tz: 'Europe/Istanbul', kind: 'exchange', sort: 1, holidayCoverage: 'table',
    week: W(WD, [P('pre', '09:40', '10:00'), P('regular', '10:00', '18:00'), P('post', '18:00', '18:10')]),
    half: [P('pre', '09:40', '10:00'), P('regular', '10:00', '12:30'), P('post', '12:30', '12:40')],
    holidays: (y) => trHolidays(y), labels: { pre: 'Açılış seansı', post: 'Kapanış seansı' },
    note: 'Pay Piyasası. Arife günlerinde yarım gün işlem yapılır (12:40).',
  },
  {
    id: 'TCMB', name: 'TCMB gösterge kurları', short: 'TCMB', country: 'TR', tz: 'Europe/Istanbul', kind: 'reference', sort: 2, holidayCoverage: 'table',
    week: W(WD, [P('regular', '15:30', '15:31')]), holidays: (y) => trHolidays(y).filter((h) => h.kind === 'closed'),
    note: 'Kurlar her iş günü 15:30 civarında yayımlanır; gün içinde değişmez.',
  },
  {
    id: 'FX', name: 'Döviz piyasası (Forex)', short: 'Forex', country: '', tz: 'America/New_York', kind: 'otc', sort: 3, holidayCoverage: 'rules',
    week: { 7: [P('regular', '17:00', '24:00')], 1: ALL, 2: ALL, 3: ALL, 4: ALL, 5: [P('regular', '00:00', '17:00')] }, holidays: fxHolidays,
    note: 'Pazar 17:00 – Cuma 17:00 (New York) kesintisiz işlem görür; hafta sonu kapalıdır.',
  },
  {
    id: 'METALS', name: 'Kıymetli madenler (spot)', short: 'Madenler', country: '', tz: 'America/New_York', kind: 'otc', sort: 4, holidayCoverage: 'rules',
    week: { 7: [P('regular', '18:00', '24:00')], ...W([1, 2, 3, 4], [P('regular', '00:00', '17:00'), P('regular', '18:00', '24:00')]), 5: [P('regular', '00:00', '17:00')] },
    holidays: commodityHolidays, labels: { break: 'Günlük ara' },
    note: 'Ons altın, gümüş, platin, paladyum. Her gün 17:00–18:00 (New York) arası kısa ara verilir.',
  },
  {
    id: 'CME', name: 'Emtia vadeli (CME Globex)', short: 'CME', country: 'US', tz: 'America/Chicago', kind: 'exchange', sort: 5, holidayCoverage: 'rules',
    week: { 7: [P('regular', '17:00', '24:00')], ...W([1, 2, 3, 4], [P('regular', '00:00', '16:00'), P('regular', '17:00', '24:00')]), 5: [P('regular', '00:00', '16:00')] },
    holidays: commodityHolidays, labels: { break: 'Günlük ara' }, note: 'Petrol, doğalgaz ve tarım vadelileri. ABD tatillerinde erken kapanış olabilir.',
  },
  { id: 'NYSE', name: 'New York Borsası (NYSE)', short: 'NYSE', country: 'US', tz: 'America/New_York', kind: 'exchange', sort: 6, holidayCoverage: 'rules', week: usWeek, half: usHalf, holidays: usHolidays, labels: { pre: 'Seans öncesi', post: 'Seans sonrası' } },
  { id: 'NASDAQ', name: 'Nasdaq', short: 'Nasdaq', country: 'US', tz: 'America/New_York', kind: 'exchange', sort: 7, holidayCoverage: 'rules', week: usWeek, half: usHalf, holidays: usHolidays, labels: { pre: 'Seans öncesi', post: 'Seans sonrası' } },
  {
    id: 'LSE', name: 'Londra Borsası (LSE)', short: 'LSE', country: 'GB', tz: 'Europe/London', kind: 'exchange', sort: 8, holidayCoverage: 'rules',
    week: W(WD, [P('pre', '07:50', '08:00'), P('regular', '08:00', '16:30'), P('post', '16:30', '16:35')]),
    half: [P('pre', '07:50', '08:00'), P('regular', '08:00', '12:30'), P('post', '12:30', '12:35')], holidays: ukHolidays, labels: { pre: 'Açılış müzayedesi', post: 'Kapanış müzayedesi' },
  },
  {
    id: 'XETRA', name: 'Frankfurt (Xetra)', short: 'Xetra', country: 'DE', tz: 'Europe/Berlin', kind: 'exchange', sort: 9, holidayCoverage: 'rules',
    week: W(WD, [P('pre', '08:50', '09:00'), P('regular', '09:00', '17:30'), P('post', '17:30', '17:35')]), holidays: xetraHolidays, labels: { pre: 'Açılış müzayedesi', post: 'Kapanış müzayedesi' },
  },
  {
    id: 'EURONEXT', name: 'Euronext (Paris, Amsterdam)', short: 'Euronext', country: 'FR', tz: 'Europe/Paris', kind: 'exchange', sort: 10, holidayCoverage: 'rules',
    week: W(WD, [P('pre', '07:15', '09:00'), P('regular', '09:00', '17:30'), P('post', '17:30', '17:40')]),
    half: [P('pre', '07:15', '09:00'), P('regular', '09:00', '14:00'), P('post', '14:00', '14:05')], holidays: euronextHolidays, labels: { pre: 'Açılış öncesi', post: 'Kapanış müzayedesi' },
  },
  {
    id: 'TSE', name: 'Tokyo Borsası', short: 'Tokyo', country: 'JP', tz: 'Asia/Tokyo', kind: 'exchange', sort: 11, holidayCoverage: 'rules',
    week: W(WD, [P('regular', '09:00', '11:30'), P('regular', '12:30', '15:30')]), holidays: jpHolidays, labels: { break: 'Öğle arası' },
  },
  {
    id: 'HKEX', name: 'Hong Kong Borsası', short: 'Hong Kong', country: 'HK', tz: 'Asia/Hong_Kong', kind: 'exchange', sort: 12, holidayCoverage: 'none',
    week: W(WD, [P('pre', '09:00', '09:30'), P('regular', '09:30', '12:00'), P('regular', '13:00', '16:00'), P('post', '16:00', '16:10')]),
    half: [P('pre', '09:00', '09:30'), P('regular', '09:30', '12:00'), P('post', '12:00', '12:10')], labels: { pre: 'Açılış öncesi', post: 'Kapanış müzayedesi', break: 'Öğle arası' },
    note: 'Ay takvimine bağlı tatiller yerleşik değildir; panelden eklenebilir.',
  },
  {
    id: 'SSE', name: 'Şanghay Borsası', short: 'Şanghay', country: 'CN', tz: 'Asia/Shanghai', kind: 'exchange', sort: 13, holidayCoverage: 'none',
    week: W(WD, [P('pre', '09:15', '09:25'), P('regular', '09:30', '11:30'), P('regular', '13:00', '15:00')]), labels: { pre: 'Açılış müzayedesi', break: 'Öğle arası' },
    note: 'Ay takvimine bağlı tatiller yerleşik değildir; panelden eklenebilir.',
  },
  { id: 'CRYPTO', name: 'Kripto paralar', short: 'Kripto', country: '', tz: 'UTC', kind: 'crypto', sort: 14, always: true, week: W([1, 2, 3, 4, 5, 6, 7], ALL), holidayCoverage: 'rules', note: '7 gün 24 saat işlem görür.' },
];
export const MARKET_BY_ID = new Map(MARKETS.map((m) => [m.id, m]));
export const MARKET_IDS = MARKETS.map((m) => m.id);

// ---- Özel günler (panel) -----------------------------------------------------------------------
let custom = new Map<string, Map<string, CustomHoliday>>();
let version = 0;
export function setCustomHolidays(rows: CustomHoliday[]) {
  const m = new Map<string, Map<string, CustomHoliday>>();
  for (const r of rows) {
    if (!m.has(r.market)) m.set(r.market, new Map());
    m.get(r.market)!.set(String(r.day).slice(0, 10), r);
  }
  custom = m;
  version++;
  holidayCache.clear();
  stateCache.clear();
}

const holidayCache = new Map<string, Map<string, Holiday>>();
function holidayMap(def: MarketDef, year: number): Map<string, Holiday> {
  const key = `${def.id}:${year}:${version}`;
  let m = holidayCache.get(key);
  if (m) return m;
  m = new Map();
  for (const h of def.holidays?.(year) ?? []) m.set(h.day, h);
  for (const [day, c] of custom.get(def.id) ?? []) {
    if (!day.startsWith(`${year}-`)) continue;
    if (c.kind === 'open') m.delete(day);
    else m.set(day, { day, kind: c.kind, close: c.close_time ?? undefined, name: c.name || (c.kind === 'closed' ? 'Özel tatil' : 'Erken kapanış'), custom: true });
  }
  if (holidayCache.size > 500) holidayCache.clear();
  holidayCache.set(key, m);
  return m;
}
export function holidayOn(def: MarketDef, day: string): Holiday | undefined {
  return holidayMap(def, Number(day.slice(0, 4))).get(day);
}

/** Bir günün seans fazları (tatil ve erken kapanış uygulanmış) */
export function dayPhases(def: MarketDef, dayMs: number): { phases: Phase[]; holiday?: Holiday } {
  if (def.always) return { phases: ALL };
  const h = holidayOn(def, fmtDay(dayMs));
  if (h?.kind === 'closed') return { phases: [], holiday: h };
  const base = def.week[weekday(dayMs)] ?? [];
  if (h?.kind === 'early') {
    if (!h.custom && def.half) return { phases: def.half, holiday: h };
    const close = h.close ? hm(h.close) : null;
    if (close == null) return { phases: def.half ?? base, holiday: h };
    return { phases: base.filter((p) => p.from < close && p.kind !== 'post').map((p) => ({ ...p, to: Math.min(p.to, close) })), holiday: h };
  }
  return { phases: base, holiday: h };
}

export interface Interval { kind: PhaseKind; start: number; end: number; day: string }
/** Verilen aralıktaki seans dilimleri (UTC ms), bitişik aynı türler birleştirilmiş. */
export function intervals(def: MarketDef, from: number, to: number): Interval[] {
  const startDay = addDays(civilDayOf(from, def.tz), -1);
  const endDay = addDays(civilDayOf(to, def.tz), 1);
  const raw: Interval[] = [];
  for (let d = startDay; d <= endDay; d += DAY) {
    for (const p of dayPhases(def, d).phases) {
      const s = localToUtc(d, p.from, def.tz);
      const e = localToUtc(d, p.to, def.tz);
      if (e > s) raw.push({ kind: p.kind, start: s, end: e, day: fmtDay(d) });
    }
  }
  raw.sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const iv of raw) {
    const last = out[out.length - 1];
    if (last && last.kind === iv.kind && iv.start <= last.end) { last.end = Math.max(last.end, iv.end); continue; }
    out.push({ ...iv });
  }
  return out;
}

const stateCache = new Map<string, { until: number; st: MarketState }>();

/** Piyasanın anlık durumu. `now` verilmezse 30 sn'ye kadar önbellekten döner. */
export function marketState(def: MarketDef, nowIn?: number): MarketState {
  const now = nowIn ?? Date.now();
  if (nowIn == null) {
    const c = stateCache.get(def.id);
    if (c && now < c.until) return c.st;
  }
  const st = computeState(def, now);
  if (nowIn == null) {
    if (stateCache.size > 2000) stateCache.clear();
    stateCache.set(def.id, { until: Math.min(st.changeAt ?? Infinity, now + 30_000), st });
  }
  return st;
}

function computeState(def: MarketDef, now: number): MarketState {
  if (def.always) return { id: def.id, status: 'open', open: true, label: 'Açık', nextOpen: null, nextClose: null, changeAt: null, holiday: null };
  const ivs = intervals(def, now - 10 * DAY, now + 25 * DAY);
  const regs = ivs.filter((i) => i.kind === 'regular');
  const cur = ivs.find((i) => i.start <= now && now < i.end);
  const today = fmtDay(civilDayOf(now, def.tz));
  const hol = holidayOn(def, today) ?? null;
  let status: MarketStatus;
  if (cur) status = cur.kind === 'regular' ? 'open' : cur.kind;
  else {
    let prev: Interval | undefined;
    for (const r of regs) if (r.end <= now) prev = r;
    const next = regs.find((r) => r.start > now);
    if (hol?.kind === 'closed') status = 'holiday';
    else if (prev && next && next.start - prev.end <= 150 * MIN && fmtDay(civilDayOf(prev.end - 1, def.tz)) === fmtDay(civilDayOf(next.start, def.tz))) status = 'break';
    else status = 'closed';
  }
  const open = status === 'open';
  const nextReg = regs.find((r) => r.start > now) ?? null;
  const nextClose = open ? cur!.end : nextReg?.end ?? null;
  let changeAt: number | null = null;
  for (const i of ivs) {
    for (const t of [i.start, i.end]) if (t > now && (changeAt == null || t < changeAt)) changeAt = t;
  }
  const midnight = localToUtc(addDays(civilDayOf(now, def.tz), 1), 0, def.tz);
  if (changeAt == null || midnight < changeAt) changeAt = midnight;
  const label = status === 'open' ? 'Açık' : status === 'pre' ? def.labels?.pre ?? 'Seans öncesi' : status === 'post' ? def.labels?.post ?? 'Seans sonrası'
    : status === 'break' ? def.labels?.break ?? 'Ara' : status === 'holiday' ? 'Tatil' : 'Kapalı';
  return { id: def.id, status, open, label, nextOpen: nextReg?.start ?? null, nextClose, changeAt, holiday: hol };
}

export const isRegularOpen = (def: MarketDef, now?: number) => marketState(def, now).open;

const closeCache = new Map<string, { at: number; v: number | null }>();
/**
 * Şu an gelen bir fiyat mum oluşturmalı mı? Borsa ve tezgâh üstü piyasalarda yalnızca seans içinde
 * (açılış/kapanış seansları dahil) ve kapanıştan sonraki 20 dakikada (gecikmeli fiyatlar) evet.
 * Kripto, resmî kur (TCMB) ve özel seanslı paritelerde her zaman evet.
 */
export function candleAllowedNow(def: MarketDef): boolean {
  if (def.always || def.kind === 'custom' || def.kind === 'reference' || def.kind === 'crypto') return true;
  const st = marketState(def);
  if (st.status === 'open' || st.status === 'pre' || st.status === 'post') return true;
  const now = Date.now();
  let c = closeCache.get(def.id);
  if (!c || now - c.at > 60_000) { c = { at: now, v: lastClose(def, now) }; closeCache.set(def.id, c); }
  return c.v != null && now - c.v < 20 * 60_000;
}

/** [a, b] arasında normal seansın açık olduğu toplam süre (ms). En fazla 60 gün bakılır. */
export function tradingMsBetween(def: MarketDef, a: number, b: number): number {
  if (b <= a) return 0;
  if (def.always) return b - a;
  const from = Math.max(a, b - 60 * DAY);
  let total = 0;
  for (const i of intervals(def, from, b)) if (i.kind === 'regular') total += Math.max(0, Math.min(i.end, b) - Math.max(i.start, from));
  return total;
}

/** Şu andan önceki son normal seans kapanışı (ms) */
export function lastClose(def: MarketDef, now = Date.now()): number | null {
  if (def.always) return null;
  let last: number | null = null;
  for (const i of intervals(def, now - 15 * DAY, now)) if (i.kind === 'regular' && i.end <= now) last = i.end;
  return last;
}

/** Bugünün (piyasa saatine göre) seansları ve tatil bilgisi */
export function todaySchedule(def: MarketDef, now = Date.now()) {
  const day = civilDayOf(now, def.tz);
  const { phases, holiday } = dayPhases(def, day);
  return {
    day: fmtDay(day), holiday: holiday ?? null,
    sessions: phases.map((p) => ({ kind: p.kind, from: localToUtc(day, p.from, def.tz), to: localToUtc(day, p.to, def.tz), local: `${fmtHm(p.from)}–${p.to >= 1440 ? '24:00' : fmtHm(p.to)}` })),
  };
}

/** Haftalık program (yerel saat), panel ve API için */
export function weekSchedule(def: MarketDef) {
  const names = ['', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
  return [1, 2, 3, 4, 5, 6, 7].map((d) => ({
    day: d, name: names[d],
    sessions: (def.week[d] ?? []).map((p) => ({ kind: p.kind, from: fmtHm(p.from), to: p.to >= 1440 ? '24:00' : fmtHm(p.to) })),
  }));
}

/** [fromDay, toDay] arasındaki tatiller ve erken kapanışlar */
export function holidaysBetween(def: MarketDef, fromMs: number, toMs: number): Holiday[] {
  const out: Holiday[] = [];
  const fromDay = fmtDay(civilDayOf(fromMs, def.tz));
  const toDay = fmtDay(civilDayOf(toMs, def.tz));
  for (let y = Number(fromDay.slice(0, 4)); y <= Number(toDay.slice(0, 4)); y++) {
    for (const h of holidayMap(def, y).values()) if (h.day >= fromDay && h.day <= toDay) out.push(h);
  }
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

/** Takvim uyarıları: tatil verisi eksik olan yıllar (ör. dini bayramlar henüz girilmedi) */
export function calendarWarnings(now = Date.now()): { market: string; message: string }[] {
  const year = new Date(now).getUTCFullYear();
  const out: { market: string; message: string }[] = [];
  for (const y of [year, year + 1]) {
    if (TR_RELIGIOUS[y]) continue;
    for (const id of ['BIST', 'TCMB']) {
      const hasCustom = [...(custom.get(id)?.values() ?? [])].some((c) => c.day.startsWith(`${y}-`) && /bayram/i.test(c.name));
      if (!hasCustom) out.push({ market: id, message: `${y} yılı dini bayram günleri takvimde yok. Diyanet takvimi açıklandığında Piyasalar sayfasından ekleyin.` });
    }
  }
  return out;
}

// ---- Parite → piyasa eşlemesi --------------------------------------------------------------------
const EXCHANGE_MAP: Record<string, string> = {
  BIST: 'BIST', XIST: 'BIST', IST: 'BIST', BORSAISTANBUL: 'BIST',
  NYSE: 'NYSE', AMEX: 'NYSE', ARCA: 'NYSE', NYSEARCA: 'NYSE', BATS: 'NYSE', CBOE: 'NYSE', NYQ: 'NYSE', PCX: 'NYSE',
  NASDAQ: 'NASDAQ', NMS: 'NASDAQ', NGM: 'NASDAQ', NCM: 'NASDAQ', NAS: 'NASDAQ',
  LSE: 'LSE', LON: 'LSE', XLON: 'LSE',
  XETR: 'XETRA', XETRA: 'XETRA', FWB: 'XETRA', FRA: 'XETRA', GER: 'XETRA', ETR: 'XETRA',
  EURONEXT: 'EURONEXT', PAR: 'EURONEXT', AMS: 'EURONEXT', BRU: 'EURONEXT', EPA: 'EURONEXT', LIS: 'EURONEXT',
  TSE: 'TSE', TYO: 'TSE', JPX: 'TSE', HKEX: 'HKEX', HKG: 'HKEX', HKSE: 'HKEX', SSE: 'SSE', SHH: 'SSE', SZSE: 'SSE', SHZ: 'SSE',
  COMEX: 'CME', NYMEX: 'CME', CME: 'CME', CBOT: 'CME', TCMB: 'TCMB',
  BINANCE: 'CRYPTO', COINBASE: 'CRYPTO', KRAKEN: 'CRYPTO', BITSTAMP: 'CRYPTO', BTCTURK: 'CRYPTO', PARIBU: 'CRYPTO', OKX: 'CRYPTO', BYBIT: 'CRYPTO', CRYPTO: 'CRYPTO',
};
const COUNTRY_MAP: Record<string, string> = { TR: 'BIST', US: 'NYSE', GB: 'LSE', UK: 'LSE', DE: 'XETRA', FR: 'EURONEXT', NL: 'EURONEXT', BE: 'EURONEXT', PT: 'EURONEXT', JP: 'TSE', HK: 'HKEX', CN: 'SSE' };

export interface MarketInput { market?: string | null; exchange?: string | null; asset_class?: string | null; country?: string | null; kinds?: string[] | null }

/** Paritenin piyasası: elle seçilen, yoksa borsa/varlık sınıfı/ülke ve kaynaklara göre tahmin. */
export function resolveMarketId(s: MarketInput): string | null {
  if (s.market && MARKET_BY_ID.has(s.market)) return s.market;
  const kinds = (s.kinds ?? []).filter(Boolean);
  if (kinds.length && kinds.every((k) => k === 'tcmb')) return 'TCMB';
  const ex = String(s.exchange ?? '').toUpperCase().replace(/[^A-Z]/g, '');
  if (ex && EXCHANGE_MAP[ex]) return EXCHANGE_MAP[ex];
  const cls = String(s.asset_class ?? '');
  if (cls === 'crypto') return 'CRYPTO';
  if (cls === 'forex') return 'FX';
  if (cls === 'metal') return 'METALS';
  if (cls === 'commodity' || cls === 'futures') return 'CME';
  if (cls === 'bist') return 'BIST';
  if (cls === 'stock' || cls === 'etf' || cls === 'index') return COUNTRY_MAP[String(s.country ?? '').toUpperCase()] ?? 'NYSE';
  return null;
}

const customDefs = new Map<string, MarketDef>();
/** Seans metninden özel piyasa tanımı ("12345@09:30-16:00" ya da "24x7") */
export function customMarket(spec: string, tz: string): MarketDef {
  const key = `${spec}|${tz}`;
  const hit = customDefs.get(key);
  if (hit) return hit;
  const segs = parseSession(spec);
  const week: Partial<Record<number, Phase[]>> = {};
  if (segs !== 'always') {
    for (const sg of segs) for (const d of sg.days) (week[d] ??= []).push({ kind: 'regular', from: sg.from, to: Math.min(1440, sg.to) });
    for (const d of Object.keys(week)) week[+d]!.sort((a, b) => a.from - b.from);
  }
  const def: MarketDef = { id: segs === 'always' ? 'CUSTOM_24X7' : `CUSTOM:${spec}@${tz || 'UTC'}`, name: 'Özel seans', short: 'Özel', country: '', tz: tz || 'UTC', kind: 'custom', always: segs === 'always', week, sort: 99 };
  if (customDefs.size > 500) customDefs.clear();
  customDefs.set(key, def);
  return def;
}

/**
 * Parite için geçerli piyasa tanımı. Paritede özel seans yazılıysa o kullanılır;
 * değilse eşlenen piyasa; o da yoksa varlık sınıfının seansı.
 */
export function marketFor(s: MarketInput & { own_session?: string | null; session?: string | null; timezone?: string | null }): MarketDef {
  if (s.own_session && s.own_session.trim()) return customMarket(s.own_session.trim(), s.timezone || 'UTC');
  const id = resolveMarketId(s);
  if (id) return MARKET_BY_ID.get(id)!;
  return customMarket(s.session || '24x7', s.timezone || 'UTC');
}

/** Dış API'ye özet durum */
export function publicMarket(def: MarketDef, now?: number) {
  const st = marketState(def, now);
  return {
    id: def.kind === 'custom' ? 'CUSTOM' : def.id, name: def.name, status: st.status, open: st.open, label: st.label,
    nextOpen: st.nextOpen, nextClose: st.nextClose, holiday: st.holiday ? { name: st.holiday.name, kind: st.holiday.kind, close: st.holiday.close ?? null } : null,
  };
}

// ---- TradingView (UDF) seans bilgisi -------------------------------------------------------------
const tvDays = (days: number[]) => days.map((d) => (d % 7) + 1).sort().join('');
const tvHm = (m: number) => `${pad(Math.floor(m / 60) % 24)}${pad(m % 60)}`;

/** TradingView sembol bilgisi için seans, tatil ve düzeltme alanları */
export function udfSessionInfo(def: MarketDef, now = Date.now()) {
  if (def.always) return { session: '24x7', timezone: def.tz === 'UTC' ? 'Etc/UTC' : def.tz, session_holidays: '', corrections: '' };
  // Kapanış müzayedesi işlem ürettiği borsalarda (BIST, LSE...) kapanış seansı da oturuma dahil edilir
  const kinds: PhaseKind[] = ['BIST', 'LSE', 'XETRA', 'EURONEXT', 'HKEX'].includes(def.id) ? ['regular', 'post'] : ['regular'];
  const pick = (list: Phase[]) => {
    const out: Phase[] = [];
    for (const p of list.filter((x) => kinds.includes(x.kind)).sort((a, b) => a.from - b.from)) {
      const last = out[out.length - 1];
      if (last && p.from <= last.to) last.to = Math.max(last.to, p.to);
      else out.push({ ...p });
    }
    return out;
  };
  const groups = new Map<string, number[]>();
  for (let d = 1; d <= 7; d++) {
    const regs = pick(def.week[d] ?? []);
    if (!regs.length) continue;
    const key = regs.map((p) => `${tvHm(p.from)}-${p.to >= 1440 ? '0000' : tvHm(p.to)}`).join(',');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(d);
  }
  const session = [...groups].map(([k, days]) => `${k}:${tvDays(days)}`).join('|') || '24x7';
  const hs = holidaysBetween(def, now - 730 * DAY, now + 400 * DAY);
  const closed = hs.filter((h) => h.kind === 'closed').map((h) => h.day.replace(/-/g, ''));
  const corrections = hs.filter((h) => h.kind === 'early').map((h) => {
    const regs = pick(dayPhases(def, Date.parse(h.day)).phases);
    return regs.length ? `${regs.map((p) => `${tvHm(p.from)}-${tvHm(p.to)}`).join(',')}:${h.day.replace(/-/g, '')}` : '';
  }).filter(Boolean);
  return { session, timezone: def.tz === 'UTC' ? 'Etc/UTC' : def.tz, session_holidays: closed.join(','), corrections: corrections.length ? `${corrections.join(';')};` : '' };
}
