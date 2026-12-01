import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { get } from '../lib/api';
import { fmtNum } from '../lib/format';
import { Card, Empty, ErrorState, Field, Group, NumberInput, PageHeader, Segmented, Select, SkeletonList, Tooltip, cn } from '../ui/core';
import { I } from '../ui/icons';
import { Change } from '../ui/media';

interface RateRow { asset: string; name: string; kind: 'fiat' | 'metal' | 'crypto' | 'other'; sign: string | null; color: string | null; rate: number; changePct: number | null; path: string[]; time: number; precision: number }

const KIND_TITLE: Record<string, string> = { fiat: 'Döviz', metal: 'Değerli metaller', crypto: 'Kripto paralar', other: 'Diğer' };
const QUOTES = [{ value: 'TRY', label: '₺ TL' }, { value: 'USD', label: '$ Dolar' }, { value: 'EUR', label: '€ Euro' }];

function hue(code: string) {
  let h = 0;
  for (const c of code) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 55% 46%)`;
}

/** Kur tablosu: her birimin seçilen birim karşılığı; doğrudan parite yoksa ters/çapraz kur hesaplanır. */
export default function Rates() {
  const [quote, setQuote] = useState(() => { try { return localStorage.getItem('mc.rates.quote') || 'TRY'; } catch { return 'TRY'; } });
  const q = useQuery({ queryKey: ['rates', quote], queryFn: () => get<{ quote: string; items: RateRow[] }>('/api/rates', { quote }), refetchInterval: 5000, placeholderData: (p) => p });
  const items = q.data?.items ?? [];
  const groups = useMemo(() => {
    const m = new Map<string, RateRow[]>();
    for (const r of items) { if (!m.has(r.kind)) m.set(r.kind, []); m.get(r.kind)!.push(r); }
    return [...m.entries()];
  }, [items]);
  const pick = (v: string) => { setQuote(v); try { localStorage.setItem('mc.rates.quote', v); } catch { /* yok say */ } };

  return (
    <>
      <PageHeader title="Kurlar" subtitle="Dolar, euro, altın ve kripto paraların karşılığı. Doğrudan parite yoksa ters veya çapraz kur hesaplanır; siteleriniz aynı tabloyu /v1/rates ile alır."
        actions={<Segmented value={quote} onChange={pick} options={QUOTES} label="Karşılık birim" />} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <SkeletonList rows={8} /> : !items.length ? (
        <Empty icon={I.dollar} title="Henüz kur hesaplanamıyor" text={`Kur için ilgili pariteler gerekir (ör. USDTRY, EURUSD, XAUUSD). Pariteler sayfasından ekleyin.`} action={<Link to="/pariteler?ekle=1" className="font-semibold text-accent-text">Parite ekle</Link>} />
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex flex-col gap-6">
            {groups.map(([kind, rows]) => (
              <Group key={kind} title={KIND_TITLE[kind] ?? kind}>
                {rows.map((r) => (
                  <div key={r.asset} className="flex items-center gap-3 px-4 py-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[15px] font-bold text-white" style={{ background: r.color ?? hue(r.asset) }} aria-hidden="true">{r.sign ?? r.asset.slice(0, 2)}</span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[15px] font-semibold">{r.name}</div>
                      <div className="flex items-center gap-1.5 text-[12.5px] text-ink-3">
                        <span className="font-mono">{r.asset}</span>
                        {r.path.length > 1 && <Tooltip label={`Hesaplama: ${r.path.join(' × ')}`}><span className="cursor-help rounded-md bg-surface-2 px-1.5 py-px">çapraz</span></Tooltip>}
                        {r.path.length === 1 && r.path[0].includes('(ters)') && <Tooltip label={`Hesaplama: 1 / ${r.path[0].replace(' (ters)', '')}`}><span className="cursor-help rounded-md bg-surface-2 px-1.5 py-px">ters</span></Tooltip>}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[16px] font-bold tabular">{fmtNum(r.rate, r.precision)}</div>
                      <Change pct={r.changePct} className="text-[12.5px]" />
                    </div>
                  </div>
                ))}
              </Group>
            ))}
          </div>
          <Converter items={items} quote={q.data?.quote ?? quote} />
        </div>
      )}
    </>
  );
}

function Converter({ items, quote }: { items: RateRow[]; quote: string }) {
  const [amount, setAmount] = useState<number | null>(100);
  const [from, setFrom] = useState(items.find((x) => x.asset === 'USD')?.asset ?? items[0]?.asset ?? '');
  const row = items.find((x) => x.asset === from);
  const result = row && amount != null ? amount * row.rate : null;
  return (
    <Card className="h-fit lg:sticky lg:top-6">
      <h2 className="mb-4 text-[16px] font-bold">Çevirici</h2>
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <Field label="Tutar"><NumberInput value={amount} onChange={setAmount} min={0} /></Field>
          <Field label="Birim"><Select value={from} onChange={setFrom} className="w-32" options={items.map((x) => ({ value: x.asset, label: x.asset, hint: x.name }))} /></Field>
        </div>
        <div className={cn('rounded-2xl bg-surface-2 px-4 py-4')}>
          <div className="text-[12.5px] text-ink-2">{amount != null ? fmtNum(amount, 2) : '—'} {from} =</div>
          <div className="mt-0.5 text-[26px] font-extrabold tracking-[-0.02em] tabular">{result != null ? fmtNum(result, result >= 1 ? 2 : 6) : '—'} <span className="text-[16px] font-bold text-ink-2">{quote}</span></div>
          {row && <div className="mt-1 text-[12.5px] text-ink-3">1 {from} = {fmtNum(row.rate, row.precision)} {quote}</div>}
        </div>
      </div>
    </Card>
  );
}
