import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useInfiniteQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { fmtDateTimeSec } from '../lib/format';
import { Badge, Button, Empty, PageHeader, Segmented, Select, SkeletonList, Switch, TextInput, cn } from '../ui/core';
import { Icon, I } from '../ui/icons';

const CATS: Record<string, string> = { provider: 'Sağlayıcı', symbol: 'Parite', system: 'Sistem', security: 'Güvenlik', auth: 'Giriş', notify: 'Bildirim', ingest: 'Veri girişi', backfill: 'Geçmiş', storage: 'Depolama', news: 'Haber', api: 'API' };

interface Filter { level?: string; category?: string; provider?: number; symbol?: number; q?: string }

/** Olay günlüğü listesi: sayfalı + canlı akış (SSE). Parite ve sağlayıcı sayfalarında da kullanılır. */
export function LogList({ filter, live: liveDefault = false }: { filter: Filter; live?: boolean }) {
  const [live, setLive] = useState(liveDefault);
  const [incoming, setIncoming] = useState<any[]>([]);
  const q = useInfiniteQuery({
    queryKey: ['logs', filter],
    queryFn: ({ pageParam }) => get<any[]>('/api/logs', { ...filter, before: pageParam, limit: 80 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.length === 80 ? last[last.length - 1].ts : undefined),
  });
  useEffect(() => { setIncoming([]); }, [JSON.stringify(filter)]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!live) return;
    const p = new URLSearchParams(Object.entries(filter).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)]));
    const es = new EventSource(`/api/logs/stream?${p}`);
    es.onmessage = (e) => { try { const row = JSON.parse(e.data); setIncoming((x) => [row, ...x].slice(0, 300)); } catch { /* yok say */ } };
    return () => es.close();
  }, [live, JSON.stringify(filter)]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = [...incoming.map((r, i) => ({ ...r, id: `live-${i}-${r.ts}` })), ...(q.data?.pages.flat() ?? [])];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-end gap-2.5 px-1"><span className="text-[13.5px] font-semibold text-ink-2">Canlı izle</span><Switch checked={live} onChange={setLive} label="Canlı izle" /></div>
      {q.isLoading ? <SkeletonList rows={8} /> : !rows.length ? <Empty icon={I.list} title="Kayıt yok" text="Bu filtreyle eşleşen olay bulunamadı." /> : (
        <div className="overflow-hidden rounded-[var(--radius-group)] bg-surface divide-y divide-line">
          {rows.map((r: any) => <LogRow key={r.id} r={r} />)}
        </div>
      )}
      {q.hasNextPage && <div className="flex justify-center"><Button variant="secondary" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Daha eski kayıtlar</Button></div>}
    </div>
  );
}

function LogRow({ r }: { r: any }) {
  const [open, setOpen] = useState(false);
  const tone = r.level === 'error' ? 'bad' : r.level === 'warn' ? 'warn' : 'neutral';
  return (
    <button type="button" onClick={() => r.details && setOpen(!open)} className="flex w-full gap-3 px-4 py-3 text-left">
      <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', r.level === 'error' ? 'bg-down' : r.level === 'warn' ? 'bg-warn' : 'bg-ink-3')} />
      <div className="min-w-0 flex-1">
        <div className="text-[14px] leading-snug break-words">{r.message}{r.count > 1 && <span className="ml-1.5 text-[12px] font-semibold text-ink-3">×{r.count}</span>}</div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-3">
          <span className="tabular">{fmtDateTimeSec(r.ts)}</span>
          <Badge tone={tone as any}>{CATS[r.category] ?? r.category}</Badge>
          {r.provider_name && <span>{r.provider_name}</span>}
          {r.symbol_code && <span className="font-semibold text-ink-2">{r.symbol_code}</span>}
        </div>
        {open && r.details && <pre className="mt-2 max-h-56 overflow-auto rounded-lg bg-surface-2 p-2.5 font-mono text-[11.5px]">{JSON.stringify(r.details, null, 2)}</pre>}
      </div>
    </button>
  );
}

export default function Logs() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [debounced, setDebounced] = useState(q);
  useEffect(() => { const t = setTimeout(() => setDebounced(q), 350); return () => clearTimeout(t); }, [q]);
  const level = params.get('level') ?? '';
  const category = params.get('category') ?? '';
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };
  return (
    <>
      <PageHeader title="Loglar" subtitle="Sağlayıcı hataları, kaynak değişimleri, güvenlik olayları ve sistem kayıtları. Ayrıntı için kayda dokunun." />
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <TextInput leading={I.search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Mesajda ara" className="sm:flex-1" />
        <Segmented value={level || 'all'} onChange={(v) => set('level', v === 'all' ? '' : v)} options={[{ value: 'all', label: 'Tümü' }, { value: 'warn', label: 'Uyarı+' }, { value: 'error', label: 'Hata' }]} />
        <Select value={category} onChange={(v) => set('category', v)} className="sm:w-48" placeholder="Tüm kategoriler" options={[{ value: '', label: 'Tüm kategoriler' }, ...Object.entries(CATS).map(([k, v]) => ({ value: k, label: v }))]} />
      </div>
      <LogList filter={{ level: level || undefined, category: category || undefined, q: debounced || undefined }} live />
    </>
  );
}

export { Icon };
