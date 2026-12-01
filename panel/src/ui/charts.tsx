import { useMemo, type ReactNode } from 'react';
import { Area, AreaChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { cn } from './core';
import { fmtCompact, fmtNum } from '../lib/format';

/**
 * Grafikler (dataviz yönergeleri): ince 2px çizgiler, geri planda kalan ızgara, tek eksen,
 * sabit sırayla kategorik renkler, artı imleçli ipucu, 2+ dizide gösterge.
 */
export const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)', 'var(--s6)', 'var(--s7)', 'var(--s8)'];

export interface SeriesDef { key: string; label: string; slot?: number }

const tickStyle = { fill: 'var(--ink-3)', fontSize: 11.5, fontFamily: 'var(--font-sans)' };

function timeLabel(v: number, span: number) {
  const d = new Date(v);
  if (span <= 2 * 86400_000) return d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('tr-TR', { day: '2-digit', month: 'short' });
}

function ChartTooltip({ active, payload, label, series, format, span }: any) {
  if (!active || !payload?.length) return null;
  const d = new Date(label);
  return (
    <div className="rounded-2xl border border-line bg-elevated px-3.5 py-2.5 shadow-[var(--shadow-pop)] min-w-[170px]">
      <div className="mb-1.5 text-[12px] font-semibold text-ink-3">{span <= 2 * 86400_000 ? d.toLocaleString('tr-TR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('tr-TR', { day: '2-digit', month: 'long', year: 'numeric' })}</div>
      {series.map((s: SeriesDef, i: number) => {
        const p = payload.find((x: any) => x.dataKey === s.key);
        return (
          <div key={s.key} className="flex items-center justify-between gap-4 py-0.5 text-[13px]">
            <span className="flex items-center gap-2 text-ink-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: SERIES[(s.slot ?? i) % 8] }} />{s.label}</span>
            <span className="tabular font-semibold text-ink">{p?.value == null ? '—' : format(p.value)}</span>
          </div>
        );
      })}
    </div>
  );
}

export function Legend({ series }: { series: SeriesDef[] }) {
  if (series.length < 2) return null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5">
      {series.map((s, i) => (
        <span key={s.key} className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: SERIES[(s.slot ?? i) % 8] }} />{s.label}</span>
      ))}
    </div>
  );
}

export function TimeChart({ data, series, height = 220, format = (v: number) => fmtNum(v), kind = 'area', stacked = false }: { data: Record<string, any>[]; series: SeriesDef[]; height?: number; format?: (v: number) => string; kind?: 'area' | 'line'; stacked?: boolean }) {
  const rows = useMemo(() => data.map((d) => ({ ...d, t: typeof d.t === 'number' ? d.t : new Date(d.t).getTime() })), [data]);
  const span = rows.length > 1 ? rows[rows.length - 1].t - rows[0].t : 0;
  if (!rows.length) return <div className="flex items-center justify-center text-[13.5px] text-ink-3" style={{ height }}>Bu aralıkta veri yok</div>;
  const common = (
    <>
      <CartesianGrid vertical={false} stroke="var(--grid)" />
      <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={(v) => timeLabel(v, span)} tick={tickStyle} axisLine={false} tickLine={false} minTickGap={36} />
      <YAxis tickFormatter={(v) => fmtCompact(v)} tick={tickStyle} axisLine={false} tickLine={false} width={48} allowDecimals={false} />
      <Tooltip cursor={{ stroke: 'var(--line-strong)', strokeWidth: 1 }} content={<ChartTooltip series={series} format={format} span={span} />} isAnimationActive={false} />
    </>
  );
  return (
    <div className="flex flex-col gap-3">
      <Legend series={series} />
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          {kind === 'line' ? (
            <LineChart data={rows} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
              {common}
              {series.map((s, i) => <Line key={s.key} dataKey={s.key} name={s.label} type="monotone" stroke={SERIES[(s.slot ?? i) % 8]} strokeWidth={2} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--surface)' }} isAnimationActive={false} />)}
            </LineChart>
          ) : (
            <AreaChart data={rows} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
              <defs>
                {series.map((s, i) => (
                  <linearGradient key={s.key} id={`g-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={SERIES[(s.slot ?? i) % 8]} stopOpacity={0.22} />
                    <stop offset="100%" stopColor={SERIES[(s.slot ?? i) % 8]} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>
              {common}
              {series.map((s, i) => <Area key={s.key} dataKey={s.key} name={s.label} type="monotone" stackId={stacked ? 'a' : undefined} stroke={SERIES[(s.slot ?? i) % 8]} strokeWidth={2} fill={`url(#g-${s.key})`} activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--surface)' }} isAnimationActive={false} />)}
            </AreaChart>
          )}
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** Yatay çubuk listesi (sıralı karşılaştırma); değerler doğrudan etiketli. */
export function BarList({ items, format = (v: number) => fmtNum(v), slot = 0, empty = 'Veri yok' }: { items: { label: ReactNode; value: number; sub?: ReactNode; key?: string | number }[]; format?: (v: number) => string; slot?: number; empty?: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  if (!items.length) return <div className="py-6 text-center text-[13.5px] text-ink-3">{empty}</div>;
  return (
    <div className="flex flex-col gap-2.5">
      {items.map((it, i) => (
        <div key={it.key ?? i} className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-3 text-[13.5px]">
            <span className="min-w-0 truncate font-semibold">{it.label}</span>
            <span className="tabular shrink-0 font-semibold text-ink">{format(it.value)}{it.sub && <span className="ml-1.5 font-medium text-ink-3">{it.sub}</span>}</span>
          </div>
          <div className="h-2 w-full rounded-full bg-surface-2 overflow-hidden">
            <div className="h-full rounded-full" style={{ width: `${Math.max(2, (it.value / max) * 100)}%`, background: SERIES[slot % 8] }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Dağılım çubuğu (durumlar): parçalar arası 2px boşluk, altında etiketli gösterge. */
export function SplitBar({ parts, className }: { parts: { label: string; value: number; color: string }[]; className?: string }) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  return (
    <div className={cn('flex flex-col gap-2.5', className)}>
      <div className="flex h-3 w-full gap-[2px] overflow-hidden rounded-full bg-surface-2">
        {total > 0 && parts.filter((p) => p.value > 0).map((p) => <div key={p.label} title={`${p.label}: ${p.value}`} style={{ flex: p.value, background: p.color }} />)}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {parts.map((p) => (
          <span key={p.label} className="flex items-center gap-1.5 text-[12.5px] text-ink-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: p.color }} />{p.label}<span className="tabular font-semibold text-ink">{fmtNum(p.value)}</span></span>
        ))}
      </div>
    </div>
  );
}

/** Basit çizgi (satır içi küçük grafik) */
export function Spark({ values, width = 96, height = 28, color = 'var(--s1)' }: { values: number[]; width?: number; height?: number; color?: string }) {
  if (values.length < 2) return <svg width={width} height={height} />;
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * width},${height - 2 - ((v - min) / span) * (height - 4)}`).join(' ');
  return <svg width={width} height={height} aria-hidden="true"><polyline points={pts} fill="none" stroke={color} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" /></svg>;
}
