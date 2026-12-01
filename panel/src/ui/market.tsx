import { cn } from './core';
import { KIND_LABEL, clockOf, marketHint, statusTone, type MarketBrief, type MarketInfo } from '../lib/markets';

const DOT: Record<string, string> = { good: 'bg-up', info: 'bg-accent', warn: 'bg-warn', muted: 'bg-ink-3', neutral: 'bg-ink-3', bad: 'bg-down' };
const TXT: Record<string, string> = { good: 'text-up', info: 'text-accent-text', warn: 'text-warn', muted: 'text-ink-2', neutral: 'text-ink-2', bad: 'text-down' };

/** Piyasa durumu: renkli nokta + metin (renk tek başına anlam taşımaz) */
export function MarketPill({ m, className, size = 'md' }: { m: Pick<MarketBrief, 'status' | 'label'>; className?: string; size?: 'sm' | 'md' }) {
  const tone = statusTone(m.status);
  return (
    <span className={cn('inline-flex items-center gap-1.5 font-semibold whitespace-nowrap', size === 'sm' ? 'text-[12px]' : 'text-[13px]', TXT[tone], className)}>
      <span className={cn('h-2 w-2 rounded-full', DOT[tone], m.status === 'open' && 'pulse-dot')} />
      {m.label}
    </span>
  );
}

/** Durum + geri sayım tek satırda: "Açık · Kapanışa 2 sa 10 dk" */
export function MarketLine({ m, now, name, className }: { m: MarketBrief & { type?: string }; now?: number; name?: string; className?: string }) {
  return (
    <span className={cn('inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px]', className)}>
      {name && <span className="font-semibold text-ink">{name}</span>}
      <MarketPill m={m} />
      <span className="text-ink-3">{marketHint(m, now)}</span>
    </span>
  );
}

const SEG: Record<string, string> = { regular: 'bg-up', pre: 'bg-accent/60', post: 'bg-accent/60' };

/** Türkiye saatiyle 24 saatlik seans çubuğu ve "şimdi" çizgisi */
export function SessionBar({ m, now, compact }: { m: Pick<MarketInfo, 'dayBar' | 'name'>; now: number; compact?: boolean }) {
  const { from, to, parts } = m.dayBar;
  const span = Math.max(1, to - from);
  const pct = (t: number) => `${(((t - from) / span) * 100).toFixed(3)}%`;
  const label = parts.length
    ? `Bugünkü seanslar (Türkiye saati): ${parts.map((p) => `${clockOf(p.from)}–${clockOf(p.to)} ${KIND_LABEL[p.kind].toLowerCase()}`).join(', ')}`
    : 'Bugün seans yok';
  const nowIn = now >= from && now <= to;
  return (
    <div className="w-full" role="img" aria-label={label}>
      <div className={cn('relative w-full overflow-hidden rounded-full bg-surface-2', compact ? 'h-2' : 'h-2.5')}>
        {parts.map((p, i) => (
          <span key={i} className={cn('absolute inset-y-0', SEG[p.kind])} style={{ left: pct(p.from), width: `calc(${pct(p.to)} - ${pct(p.from)})` }} />
        ))}
      </div>
      <div className="relative h-0">
        {nowIn && <span className="absolute -top-[13px] h-4 w-[2px] -translate-x-1/2 rounded-full bg-ink" style={{ left: pct(now) }} />}
      </div>
      {!compact && (
        <div className="mt-1.5 flex justify-between text-[11px] tabular text-ink-3">
          <span>00</span><span>06</span><span>12</span><span>18</span><span>24</span>
        </div>
      )}
    </div>
  );
}
