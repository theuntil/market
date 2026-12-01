import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createChart, AreaSeries, ColorType, CrosshairMode, LineStyle, type IChartApi, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts';
import { get } from '../lib/api';
import { useIsDark } from '../lib/session';
import { safeHref, fmtDate } from '../lib/format';
import type { MarketBrief } from '../lib/markets';
import { Segmented, Skeleton, cn } from './core';
import { Change, Price } from './media';
import { Icon, I } from './icons';
import { Sheet } from './sheet';
import { MarketLine } from './market';

export interface ChartBar { t: number; o: number; h: number; l: number; c: number; v: number }
export interface NewsItem { id: number; title: string; url: string | null; image: string | null; source: string; sourceLogo?: string | null; publishedAt: number }
export interface NewsEvent { t: number; count: number; items: NewsItem[] }
interface ChartPayload { range: string; res: string; fallback: boolean; last: number | null; bars: ChartBar[]; events: NewsEvent[] }

/** Grafik aralıkları: kısa aralıklarda ince, uzunlarda kalın mumlar. Aralık son kayıtlı veriden geriye sayılır. */
export const RANGES = [
  { id: '1D', label: '1G', desc: 'Son 24 saat', closedDesc: 'Son işlem günü' },
  { id: '1W', label: '1H', desc: 'Son 1 hafta', closedDesc: 'Son 1 hafta' },
  { id: '1M', label: '1A', desc: 'Son 1 ay', closedDesc: 'Son 1 ay' },
  { id: '3M', label: '3A', desc: 'Son 3 ay', closedDesc: 'Son 3 ay' },
  { id: '1Y', label: '1Y', desc: 'Son 1 yıl', closedDesc: 'Son 1 yıl' },
  { id: '5Y', label: '5Y', desc: 'Son 5 yıl', closedDesc: 'Son 5 yıl' },
  { id: 'ALL', label: 'Tümü', desc: 'Tüm geçmiş', closedDesc: 'Tüm geçmiş' },
] as const;
export type RangeId = (typeof RANGES)[number]['id'];

const RES_MS: Record<string, number> = { '5m': 300_000, '30m': 1_800_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000, '1w': 604_800_000 };
const NEWS_KEY = 'mc.chart.news';

function css(name: string) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
function withAlpha(color: string, a: number) {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}
const fmtTime = (ms: number, long: boolean) => new Date(ms).toLocaleString('tr-TR', long
  ? { day: 'numeric', month: 'long', year: 'numeric' }
  : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const newsTime = (ms: number) => new Date(ms).toLocaleString('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Canlı gelen haberi grafikteki mumlara oturtur (haber hangi mumun içindeyse; yoksa son mum). */
function mergeLive(events: NewsEvent[], live: NewsItem[], bars: ChartBar[]) {
  if (!live.length || !bars.length) return events;
  const out = new Map(events.map((e) => [e.t, { ...e, items: [...e.items] }]));
  const seen = new Set(events.flatMap((e) => e.items.map((i) => i.id)));
  for (const it of live) {
    if (seen.has(it.id) || it.publishedAt < bars[0].t) continue;
    let idx = bars.length - 1;
    for (let lo = 0, hi = bars.length - 1; lo <= hi;) { const mid = (lo + hi) >> 1; if (bars[mid].t <= it.publishedAt) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
    const t = bars[idx].t;
    const e = out.get(t) ?? { t, count: 0, items: [] };
    e.count++;
    e.items = [it, ...e.items].slice(0, 5);
    out.set(t, e);
    seen.add(it.id);
  }
  return [...out.values()].sort((a, b) => a.t - b.t);
}

/**
 * Revolut tarzı fiyat grafiği: büyük canlı fiyat, aralık seçici, alan grafiği ve haber işaretleri.
 * Grafik üzerinde gezinince fiyat ve tarih o noktayı gösterir; haberli mumda haber kartı açılır.
 * Piyasa kapalıyken son işlem gününün verileri gösterilir.
 */
export function PriceHero({ symbolId, precision, live, title, height = 260, defaultRange = '1D', compact, market, liveNews }: {
  symbolId: number; precision: number; live?: { p: number; t: number; chp?: number | null } | null; title?: React.ReactNode;
  height?: number; defaultRange?: RangeId; compact?: boolean; market?: (MarketBrief & { type?: string }) | null; liveNews?: NewsItem[];
}) {
  const [range, setRange] = useState<RangeId>(defaultRange);
  const [showNews, setShowNews] = useState(() => { try { return localStorage.getItem(NEWS_KEY) !== '0'; } catch { return true; } });
  const r = RANGES.find((x) => x.id === range)!;
  const q = useQuery({
    queryKey: ['chart', symbolId, range, showNews],
    queryFn: () => get<ChartPayload>(`/api/symbols/${symbolId}/chart`, { range, news: showNews ? '1' : '0' }),
    refetchInterval: range === '1D' ? 60_000 : 5 * 60_000,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
  const bars = q.data?.bars ?? [];
  const events = useMemo(() => (showNews ? mergeLive(q.data?.events ?? [], liveNews ?? [], bars) : []), [q.data, liveNews, bars, showNews]);
  const [hover, setHover] = useState<{ p: number; t: number } | null>(null);
  const first = bars.length ? bars[0].o || bars[0].c : null;
  const lastPrice = live?.p ?? (bars.length ? bars[bars.length - 1].c : null);
  const shown = hover?.p ?? lastPrice;
  const rangeChange = first && shown != null ? ((shown - first) / first) * 100 : null;
  const up = (rangeChange ?? 0) >= 0;
  const res = q.data?.res ?? '5m';
  const lastT = bars.length ? bars[bars.length - 1].t : 0;
  // Son mum 2 saatten eskiyse piyasa kapalıdır: "Son işlem günü"
  const stale = lastT > 0 && Date.now() - lastT > 2 * 3_600_000 && market?.status !== 'open';
  const desc = stale ? `${r.closedDesc} · ${fmtDate(lastT)}` : r.desc;
  const newsCount = events.reduce((a, e) => a + e.count, 0);

  const toggleNews = () => {
    const next = !showNews;
    setShowNews(next);
    try { localStorage.setItem(NEWS_KEY, next ? '1' : '0'); } catch { /* yok say */ }
  };

  return (
    <div className={cn('rounded-[var(--radius-card)] bg-surface', compact ? 'p-4' : 'p-5')}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {title}
          <div className={cn('font-extrabold tracking-[-0.03em] tabular', compact ? 'text-[28px]' : 'text-[34px] sm:text-[40px]', 'leading-tight')}>
            <Price value={shown ?? null} precision={precision} />
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px]">
            <Change pct={rangeChange} />
            <span className="text-ink-3">{hover ? fmtTime(hover.t, res === '1d' || res === '1w') : desc}</span>
          </div>
          {market && !compact && <div className="mt-1.5"><MarketLine m={market} /></div>}
        </div>
        <div className="flex max-w-full flex-col items-end gap-2">
          <Segmented size="sm" value={range} onChange={(v) => { setRange(v as RangeId); setHover(null); }} options={RANGES.map((x) => ({ value: x.id, label: x.label }))} label="Grafik aralığı" className="max-w-full overflow-x-auto" />
          <button type="button" onClick={toggleNews} aria-pressed={showNews}
            className={cn('inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-semibold transition-colors', showNews ? 'bg-accent-soft text-accent-text' : 'bg-surface-2 text-ink-2 hover:text-ink')}>
            <Icon icon={I.news} size={14} />{showNews ? (newsCount ? `${newsCount} haber` : 'Haberler açık') : 'Haberleri göster'}
          </button>
        </div>
      </div>
      <div className="mt-3">
        {q.isLoading ? <div style={{ height }}><Skeleton className="h-full w-full rounded-2xl" /></div> : !bars.length ? (
          <div className="flex items-center justify-center rounded-2xl bg-surface-2 px-6 text-center text-[13.5px] text-ink-2" style={{ height }}>
            Bu parite için henüz kayıtlı veri yok. Geçmiş veriler arka planda indiriliyor; tamamlandıkça grafik dolar.
          </div>
        ) : (
          <>
            <AreaChart bars={bars} res={res} live={live ?? null} up={up} height={height} precision={precision} onHover={setHover} events={events} />
            {q.data?.fallback && <p className="mt-2 text-[12.5px] text-ink-3">Bu aralık için gün içi veri yok; daha geniş aralıklı kayıtlar gösteriliyor.</p>}
          </>
        )}
      </div>
    </div>
  );
}

function AreaChart({ bars, res, live, up, height, precision, onHover, events }: {
  bars: ChartBar[]; res: string; live: { p: number; t: number } | null; up: boolean; height: number; precision: number;
  onHover: (x: { p: number; t: number } | null) => void; events: NewsEvent[];
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Area'> | null>(null);
  const lastTime = useRef(0);
  const dark = useIsDark();
  const data = useMemo(() => bars.map((b) => ({ time: Math.floor(b.t / 1000) as UTCTimestamp, value: b.c })), [bars]);
  const byTime = useMemo(() => new Map(events.map((e) => [e.t, e])), [events]);
  const [pos, setPos] = useState<{ e: NewsEvent; x: number }[]>([]);
  const [active, setActive] = useState<{ e: NewsEvent; x: number; pinned?: boolean } | null>(null);
  const [sheet, setSheet] = useState<NewsEvent | null>(null);
  const evRef = useRef(events);
  evRef.current = events;
  const byTimeRef = useRef(byTime);
  byTimeRef.current = byTime;

  const place = useCallback(() => {
    const ch = chartRef.current;
    if (!ch) return;
    const ts = ch.timeScale();
    const out: { e: NewsEvent; x: number }[] = [];
    for (const e of evRef.current) {
      const x = ts.timeToCoordinate(Math.floor(e.t / 1000) as UTCTimestamp);
      if (x != null) out.push({ e, x });
    }
    setPos(out);
  }, []);

  useEffect(() => {
    if (!ref.current) return;
    const color = css(up ? '--up' : '--down');
    const chart = createChart(ref.current, {
      height,
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: css('--ink-3') || '#888', fontFamily: 'Manrope Variable, system-ui, sans-serif', fontSize: 11 },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      rightPriceScale: { visible: false, scaleMargins: { top: 0.12, bottom: 0.1 } },
      leftPriceScale: { visible: false },
      timeScale: { visible: false, borderVisible: false, fixLeftEdge: true, fixRightEdge: true },
      crosshair: { mode: CrosshairMode.Magnet, horzLine: { visible: false, labelVisible: false }, vertLine: { color: css('--line-strong'), width: 1, style: LineStyle.Solid, labelVisible: false } },
      handleScroll: false,
      handleScale: false,
      localization: { locale: 'tr-TR', priceFormatter: (p: number) => p.toLocaleString('tr-TR', { minimumFractionDigits: precision, maximumFractionDigits: precision }) },
    });
    const s = chart.addSeries(AreaSeries, {
      lineColor: color, lineWidth: 2, topColor: withAlpha(color, dark ? 0.32 : 0.22), bottomColor: withAlpha(color, 0),
      priceLineVisible: false, lastValueVisible: false, crosshairMarkerRadius: 4, crosshairMarkerBorderColor: color, crosshairMarkerBackgroundColor: css('--surface') || '#fff',
      priceFormat: { type: 'price', precision, minMove: 1 / 10 ** precision },
    });
    s.setData(data);
    lastTime.current = data.length ? (data[data.length - 1].time as number) : 0;
    chart.timeScale().fitContent();
    chart.subscribeCrosshairMove((p) => {
      const v = p.time != null ? (p.seriesData.get(s) as { value?: number } | undefined)?.value : undefined;
      onHover(v != null && p.time != null ? { p: v, t: (p.time as number) * 1000 } : null);
      // Haberli mumun sütununa gelince haber kartı
      const ev = p.time != null ? byTimeRef.current.get((p.time as number) * 1000) : undefined;
      setActive((cur) => (cur?.pinned ? cur : ev && p.point ? { e: ev, x: p.point.x } : null));
    });
    chart.timeScale().subscribeSizeChange(() => requestAnimationFrame(place));
    chartRef.current = chart;
    seriesRef.current = s;
    requestAnimationFrame(place);
    return () => { chart.remove(); chartRef.current = null; seriesRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, height, dark, up, precision]);

  useEffect(() => { requestAnimationFrame(place); }, [events, place]);

  // Canlı fiyat: son noktayı günceller, yeni dönem başladıysa nokta ekler
  useEffect(() => {
    const s = seriesRef.current;
    if (!s || !live || !lastTime.current) return;
    const step = RES_MS[res] ?? 0;
    if (!step) return;
    const bucket = Math.floor(live.t / step) * step / 1000;
    if (bucket < lastTime.current) return;
    // Uzun kapalılık sonrası (ör. hafta sonu) gelen ilk fiyat son mumun hemen yanına eklenmez; yeniden yükleme bekler
    if (bucket - lastTime.current > 6 * (step / 1000)) return;
    try {
      s.update({ time: (bucket > lastTime.current ? bucket : lastTime.current) as UTCTimestamp, value: live.p });
      lastTime.current = Math.max(lastTime.current, bucket);
    } catch { /* yok say */ }
  }, [live?.p, live?.t, res]);

  const width = wrap.current?.clientWidth ?? 0;
  const cardLeft = active ? Math.max(0, Math.min(width - 288, active.x - 144)) : 0;

  return (
    <div ref={wrap} className="relative" onMouseLeave={() => { onHover(null); setActive((c) => (c?.pinned ? c : null)); }}>
      <div ref={ref} style={{ height }} className="w-full" />
      {/* Haber şeridi: zaman ekseni üzerinde işaretler */}
      {pos.length > 0 && (
        <div className="relative h-6" aria-label="Haber işaretleri">
          <div className="absolute inset-x-0 top-1/2 h-px bg-line" />
          {pos.map(({ e, x }) => {
            const on = active?.e.t === e.t;
            return (
              <button key={e.t} type="button"
                className={cn('absolute top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full font-bold text-on-accent shadow-sm transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                  e.count > 1 ? 'h-[18px] min-w-[18px] px-1 text-[10px]' : 'h-3 w-3', on ? 'scale-125 bg-accent' : 'bg-accent/85 hover:scale-110')}
                style={{ left: x }}
                aria-label={`${newsTime(e.t)}: ${e.count} haber`}
                onMouseEnter={() => setActive({ e, x })}
                onFocus={() => setActive({ e, x })}
                onBlur={() => setActive((c) => (c?.pinned ? c : null))}
                onClick={() => setSheet(e)}>
                {e.count > 1 ? (e.count > 9 ? '9+' : e.count) : null}
              </button>
            );
          })}
        </div>
      )}
      {active && (
        <div className="pointer-events-none absolute top-2 z-10 w-[288px] rounded-2xl bg-elevated p-3 shadow-[0_8px_30px_rgba(0,0,0,0.18)] ring-1 ring-line" style={{ left: cardLeft }} role="status">
          <div className="mb-1.5 flex items-center gap-1.5 text-[11.5px] font-semibold text-accent-text"><Icon icon={I.news} size={13} />{newsTime(active.e.t)} · {active.e.count} haber</div>
          <ul className="flex flex-col gap-2">
            {active.e.items.slice(0, 3).map((it) => (
              <li key={it.id} className="min-w-0">
                <div className="text-[11.5px] text-ink-3">{it.source} · {newsTime(it.publishedAt)}</div>
                <div className="line-clamp-2 text-[13px] font-semibold leading-snug text-ink">{it.title}</div>
              </li>
            ))}
          </ul>
          {active.e.count > 3 && <div className="mt-1.5 text-[12px] text-ink-3">+{active.e.count - 3} haber daha · işarete tıklayın</div>}
        </div>
      )}
      <Sheet open={!!sheet} onOpenChange={(o) => !o && setSheet(null)} title="Haberler" description={sheet ? `${newsTime(sheet.t)} civarında yayımlanan ${sheet.count} haber` : undefined}>
        <ul className="flex flex-col divide-y divide-line">
          {sheet?.items.map((it) => {
            const href = safeHref(it.url);
            return (
              <li key={it.id} className="py-3 first:pt-0">
                <div className="text-[12px] text-ink-3">{it.source} · {newsTime(it.publishedAt)}</div>
                {href ? <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="mt-0.5 inline-flex items-start gap-1 text-[15px] font-semibold leading-snug text-ink hover:text-accent-text">{it.title}<Icon icon={I.external} size={14} className="mt-1 shrink-0 text-ink-3" /></a>
                  : <div className="mt-0.5 text-[15px] font-semibold leading-snug">{it.title}</div>}
              </li>
            );
          })}
        </ul>
        {sheet && sheet.count > sheet.items.length && <p className="mt-3 text-[13px] text-ink-2">Bu zaman aralığında {sheet.count - sheet.items.length} haber daha var. Tamamı Haberler sayfasında.</p>}
      </Sheet>
    </div>
  );
}

/** Küçük çizgi grafik (liste satırları için). */
export function Sparkline({ values, width = 96, height = 32, className }: { values: number[]; width?: number; height?: number; className?: string }) {
  if (values.length < 2) return <div style={{ width, height }} className={className} />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const step = width / (values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(1)}`).join(' ');
  const up = values[values.length - 1] >= values[0];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={cn('shrink-0 overflow-visible', className)} aria-hidden="true">
      <polyline points={pts} fill="none" stroke={up ? 'var(--up)' : 'var(--down)'} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
