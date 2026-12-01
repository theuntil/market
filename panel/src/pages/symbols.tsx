import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { get, post, ApiError } from '../lib/api';
import { useCan } from '../lib/session';
import { ASSET_CLASS_LABEL, fmtNum } from '../lib/format';
import { Badge, Button, Empty, ErrorState, Field, Logo, Menu, PageHeader, Segmented, Select, SkeletonList, Status, SYMBOL_STATUS, Switch, TextInput, cn, type Option } from '../ui/core';
import { Icon, I } from '../ui/icons';
import { Sheet, useConfirm } from '../ui/sheet';
import { Change, Price } from '../ui/media';
import { useMarkets } from '../lib/markets';
import { freshest, useLiveQuotes } from '../lib/live';

const PAGE = 60;

export function useAssetClasses() {
  return useQuery({ queryKey: ['asset-classes'], queryFn: () => get<any[]>('/api/asset-classes'), staleTime: 60_000 });
}
export function useProviders() {
  return useQuery({ queryKey: ['providers'], queryFn: () => get<any[]>('/api/providers'), staleTime: 10_000 });
}

export default function Symbols() {
  const marketsQ = useMarkets();
  const marketShort = new Map((marketsQ.data?.items ?? []).map((x) => [x.id, x.short]));
  const [params, setParams] = useSearchParams();
  const can = useCan();
  const nav = useNavigate();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [debounced, setDebounced] = useState(q);
  const cls = params.get('class') ?? '';
  const status = params.get('status') ?? '';
  const provider = params.get('provider') ?? '';
  const [selecting, setSelecting] = useState(false);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [creating, setCreating] = useState(false);
  const [adding, setAdding] = useState(params.get('ekle') === '1');
  const classes = useAssetClasses();
  const providers = useProviders();

  useEffect(() => { const t = setTimeout(() => setDebounced(q), 250); return () => clearTimeout(t); }, [q]);
  const setParam = (k: string, v: string) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };

  const list = useInfiniteQuery({
    queryKey: ['symbols', debounced, cls, status, provider],
    queryFn: ({ pageParam }) => get('/api/symbols', { q: debounced, class: cls, status, provider, limit: PAGE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last: any, pages) => (pages.length * PAGE < last.total ? pages.length * PAGE : undefined),
    refetchInterval: 15000,
  });
  const items = useMemo(() => list.data?.pages.flatMap((p: any) => p.items) ?? [], [list.data]);
  const liveMap = useLiveQuotes(items.slice(0, 100).map((x: any) => x.code));
  const total = list.data?.pages[0]?.total ?? 0;

  const bulk = useMutation({
    mutationFn: (b: { action: string; value?: string }) => post('/api/symbols/bulk', { ids: [...sel], ...b }),
    onSuccess: (r: any, b) => { toast.success(`${fmtNum(r.count)} parite güncellendi`); if (b.action === 'delete') setSel(new Set()); void qc.invalidateQueries({ queryKey: ['symbols'] }); },
    onError: (e: ApiError) => toast.error(e.message),
  });

  const classOptions: Option[] = [{ value: '', label: 'Tüm sınıflar' }, ...(classes.data ?? []).filter((c) => c.symbols > 0).map((c) => ({ value: c.id, label: `${c.name} (${c.symbols})` }))];
  const toggle = (id: number) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <>
      <PageHeader title="Pariteler" subtitle={list.data ? `${fmtNum(total)} parite. Her biri, sağlayıcıların öncelik sırasıyla beslenir.` : ' '}
        actions={can('symbols.edit') && <>
          <Button variant="secondary" icon={I.edit} onClick={() => setCreating(true)} className="hidden sm:inline-flex">Elle ekle</Button>
          <Button icon={I.add} onClick={() => setAdding(true)}>Parite ekle</Button>
        </>} />

      <div className="mb-4 flex flex-col gap-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <TextInput leading={I.search} placeholder="Kod veya ad ara (ör. USDTRY, altın, THYAO)" value={q} onChange={(e) => { setQ(e.target.value); setParam('q', e.target.value); }} className="sm:flex-1" />
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <Select value={cls} onChange={(v) => setParam('class', v)} options={classOptions} placeholder="Tüm sınıflar" className="sm:w-48" />
            <Select value={status} onChange={(v) => setParam('status', v)} placeholder="Tüm durumlar" className="sm:w-44" options={[{ value: '', label: 'Tüm durumlar' }, ...Object.entries(SYMBOL_STATUS).map(([k, v]) => ({ value: k, label: v.label }))]} />
            <Select value={provider} onChange={(v) => setParam('provider', v)} placeholder="Tüm kaynaklar" className="col-span-2 sm:w-48" options={[{ value: '', label: 'Tüm kaynaklar' }, ...(providers.data ?? []).map((p) => ({ value: String(p.id), label: p.name }))]} />
          </div>
        </div>
        {can('symbols.edit') && (
          <div className="flex items-center justify-between gap-2">
            <button type="button" onClick={() => { setSelecting(!selecting); setSel(new Set()); }} className="text-[14px] font-semibold text-accent-text">{selecting ? 'Seçimi bitir' : 'Seç'}</button>
            {selecting && <button type="button" className="text-[14px] font-semibold text-accent-text" onClick={() => setSel(sel.size === items.length ? new Set() : new Set(items.map((i: any) => i.id)))}>{sel.size === items.length && items.length ? 'Hiçbirini seçme' : 'Tümünü seç'}</button>}
          </div>
        )}
      </div>

      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : list.isLoading ? <SkeletonList rows={10} /> : !items.length ? (
        <Empty icon={I.coins} title={debounced || cls || status || provider ? 'Eşleşen parite yok' : 'Henüz parite yok'} text={debounced || cls || status ? 'Filtreleri değiştirmeyi deneyin.' : 'Sağlayıcıların listelerinden arayıp tek tıkla ekleyin; kaynaklar otomatik bağlanır.'}
          action={can('symbols.edit') && !debounced && <Button icon={I.add} onClick={() => setAdding(true)}>Parite ekle</Button>} />
      ) : (
        <div className="overflow-hidden rounded-[var(--radius-group)] bg-surface divide-y divide-line">
          {items.map((s: any) => {
            const st = SYMBOL_STATUS[s.is_active ? s.live?.status ?? 'waiting' : 'inactive'] ?? SYMBOL_STATUS.waiting;
            const checked = sel.has(s.id);
            return (
              <button key={s.id} type="button" onClick={() => (selecting ? toggle(s.id) : nav(`/pariteler/${s.id}`))} className={cn('flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2/60', checked && 'bg-accent-soft')}>
                {selecting && <span className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2', checked ? 'border-accent bg-accent text-white' : 'border-line-strong')}>{checked && <Icon icon={I.check} size={14} stroke={3} />}</span>}
                <Logo name={s.code} light={s.logo_light} dark={s.logo_dark} color={s.color} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[15px] font-bold">{s.code}</span>
                    {s.is_synthetic && <Badge tone="info">Formül</Badge>}
                  </div>
                  <div className="flex items-center gap-1.5 text-[13px] text-ink-2"><span className="truncate">{s.name}</span>{s.marketId && <span className="shrink-0 text-ink-3">· {marketShort.get(s.marketId) ?? s.marketId}{s.marketStatus === 'holiday' ? ' (tatil)' : ''}</span>}</div>
                </div>
                <div className="hidden w-36 md:block"><Badge tone="neutral">{ASSET_CLASS_LABEL[s.asset_class] ?? s.asset_class}</Badge></div>
                <div className="hidden w-40 lg:block"><Status tone={st.tone} label={st.label} pulse={st.tone === 'good'} /></div>
                <div className="w-[118px] text-right">
                  <div className="text-[15px] font-bold"><Price value={freshest(s.quote, liveMap[s.code])?.p ?? null} precision={s.price_precision} /></div>
                  <Change pct={freshest(s.quote, liveMap[s.code])?.chp} className="text-[12.5px]" />
                </div>
                {!selecting && <Icon icon={I.right} size={18} className="shrink-0 text-ink-3" />}
              </button>
            );
          })}
        </div>
      )}
      {list.hasNextPage && <div className="mt-4 flex justify-center"><Button variant="secondary" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Daha fazla göster</Button></div>}

      {selecting && sel.size > 0 && (
        <div className="fixed inset-x-0 bottom-[calc(76px+env(safe-area-inset-bottom))] lg:bottom-6 z-50 flex justify-center px-3">
          <div className="flex items-center gap-2 rounded-full bg-ink py-2 pl-5 pr-2 text-bg shadow-[0_12px_40px_rgba(0,0,0,0.28)]">
            <span className="text-[14px] font-semibold">{sel.size} seçili</span>
            <Button size="sm" variant="secondary" loading={bulk.isPending} onClick={() => bulk.mutate({ action: 'activate' })}>Aktifleştir</Button>
            <Button size="sm" variant="secondary" onClick={() => bulk.mutate({ action: 'deactivate' })}>Pasifleştir</Button>
            <Menu trigger={<button type="button" aria-label="Diğer toplu işlemler" className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15"><Icon icon={I.more} size={18} /></button>} items={[
              { label: 'Geçmişi doldur', icon: I.download, onSelect: () => bulk.mutate({ action: 'backfill' }) },
              ...((classes.data ?? []).slice(0, 13).map((c) => ({ label: `Sınıf: ${c.name}`, icon: I.layers, onSelect: () => bulk.mutate({ action: 'class', value: c.id }) }))),
              'sep',
              { label: 'Sil', icon: I.trash, danger: true, disabled: !can('symbols.delete'), onSelect: async () => {
                if (await confirm({ title: `${sel.size} parite silinsin mi?`, message: 'Pariteler, kaynak eşlemeleri ve kayıtlı tüm mum geçmişi silinir. Bu işlem geri alınamaz.', confirmText: 'Sil', danger: true, typeToConfirm: sel.size > 5 ? 'SİL' : undefined })) bulk.mutate({ action: 'delete' });
              } },
            ]} />
          </div>
        </div>
      )}

      <NewSymbolSheet open={creating} onClose={() => setCreating(false)} />
      <CatalogSheet open={adding} initialProvider={params.get('kaynak') ?? ''} onClose={() => { setAdding(false); if (params.get('ekle') || params.get('kaynak')) { const p = new URLSearchParams(params); p.delete('ekle'); p.delete('kaynak'); setParams(p, { replace: true }); } }} onManual={() => { setAdding(false); setCreating(true); }} />
    </>
  );
}

// ---- Yeni parite -------------------------------------------------------------------
const emptyNew = { code: '', name: '', short_name: '', asset_class: 'forex', base_asset: '', quote_asset: '', exchange: '', price_precision: 4, is_synthetic: false, formula: '' };

function NewSymbolSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [f, setF] = useState(emptyNew);
  const [sources, setSources] = useState<{ providerId: number; providerName: string; providerSymbol: string; enabled: boolean; on: boolean }[]>([]);
  const [backfill, setBackfill] = useState(true);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [formula, setFormula] = useState<{ deps?: string[]; value?: number | null; error?: string } | null>(null);
  const classes = useAssetClasses();
  const qc = useQueryClient();
  const nav = useNavigate();
  useEffect(() => { if (open) { setF(emptyNew); setSources([]); setErrs({}); setFormula(null); } }, [open]);

  // Kaynak önerileri (otomatik eşleme)
  useEffect(() => {
    if (!open || f.is_synthetic || f.code.length < 2) return;
    const t = setTimeout(async () => {
      try {
        const r = await post<any[]>('/api/symbols/suggest-sources', { code: f.code, asset_class: f.asset_class, base_asset: f.base_asset, quote_asset: f.quote_asset, exchange: f.exchange });
        setSources((prev) => r.map((x) => { const old = prev.find((p) => p.providerId === x.providerId); return { ...x, providerSymbol: old?.providerSymbol ?? x.providerSymbol, on: old?.on ?? x.enabled }; }));
      } catch { /* yok say */ }
    }, 350);
    return () => clearTimeout(t);
  }, [open, f.code, f.asset_class, f.base_asset, f.quote_asset, f.exchange, f.is_synthetic]);

  useEffect(() => {
    if (!f.is_synthetic || !f.formula.trim()) { setFormula(null); return; }
    const t = setTimeout(async () => {
      try { setFormula(await post('/api/symbols/validate-formula', { formula: f.formula, code: f.code || undefined })); }
      catch (e) { setFormula({ error: (e as ApiError).message }); }
    }, 400);
    return () => clearTimeout(t);
  }, [f.formula, f.is_synthetic, f.code]);

  // Kod yazılınca baz/karşılık tahmini (USDTRY → USD/TRY)
  const onCode = (v: string) => {
    const code = v.toUpperCase().replace(/\s/g, '');
    const m = code.match(/^([A-Z]{3,5})(USDT|USDC|USD|TRY|EUR|GBP|JPY|CHF|BTC|ETH)$/);
    setF((x) => ({ ...x, code, ...(m && !x.base_asset && !x.quote_asset ? {} : {}), base_asset: m ? m[1] : x.base_asset, quote_asset: m ? m[2] : x.quote_asset }));
  };

  const create = useMutation({
    mutationFn: () => post<{ id: number }>('/api/symbols', {
      ...f, formula: f.is_synthetic ? f.formula : null, backfill,
      sources: f.is_synthetic ? [] : sources.filter((s) => s.on && s.providerSymbol).map((s) => ({ providerId: s.providerId, providerSymbol: s.providerSymbol, enabled: true, transform: {} })),
    }),
    onSuccess: (r) => { toast.success(`${f.code} eklendi`); void qc.invalidateQueries({ queryKey: ['symbols'] }); onClose(); nav(`/pariteler/${r.id}`); },
    onError: (e: ApiError) => { setErrs(e.fields ?? {}); toast.error(e.message); },
  });

  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title="Yeni parite" description="Kod, API'de kullanılacak benzersiz addır (ör. USDTRY, GAUTRY, THYAO)." size="lg" dismissable={false}
      footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button loading={create.isPending} disabled={!f.code || !f.name || (f.is_synthetic && (!f.formula || !!formula?.error))} onClick={() => create.mutate()}>Pariteyi ekle</Button></>}>
      <div className="flex flex-col gap-5">
        <Segmented value={f.is_synthetic ? 'syn' : 'normal'} onChange={(v) => setF({ ...f, is_synthetic: v === 'syn' })} options={[{ value: 'normal', label: 'Sağlayıcıdan gelen' }, { value: 'syn', label: 'Formülle hesaplanan' }]} />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Kod" error={errs.code}><TextInput value={f.code} onChange={(e) => onCode(e.target.value)} placeholder="USDTRY" mono autoFocus /></Field>
          <Field label="Ad" error={errs.name}><TextInput value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Dolar / Türk Lirası" /></Field>
          <Field label="Kısa ad" optional><TextInput value={f.short_name} onChange={(e) => setF({ ...f, short_name: e.target.value })} placeholder="USD/TRY" /></Field>
          <Field label="Varlık sınıfı"><Select value={f.asset_class} onChange={(v) => setF({ ...f, asset_class: v })} options={(classes.data ?? []).map((c) => ({ value: c.id, label: c.name }))} /></Field>
          <Field label="Baz varlık" optional hint="Otomatik eşleme için (ör. USD, BTC)"><TextInput value={f.base_asset} onChange={(e) => setF({ ...f, base_asset: e.target.value.toUpperCase() })} placeholder="USD" /></Field>
          <Field label="Karşılık para" optional hint="Ör. TRY, USDT"><TextInput value={f.quote_asset} onChange={(e) => setF({ ...f, quote_asset: e.target.value.toUpperCase() })} placeholder="TRY" /></Field>
          <Field label="Borsa" optional hint="Hisseler için (BIST, NASDAQ)"><TextInput value={f.exchange} onChange={(e) => setF({ ...f, exchange: e.target.value.toUpperCase() })} /></Field>
          <Field label="Ondalık basamak"><Select value={String(f.price_precision)} onChange={(v) => setF({ ...f, price_precision: Number(v) })} options={[0, 1, 2, 3, 4, 5, 6, 8].map((n) => ({ value: String(n), label: `${n} basamak` }))} /></Field>
        </div>
        {f.is_synthetic ? (
          <Field label="Formül" hint={<>Diğer paritelerin kodlarıyla hesaplanır. Örnek gram altın: <code className="font-mono">XAUUSD * USDTRY / 31.1034768</code></>} error={formula?.error ?? errs.formula}>
            <TextInput value={f.formula} onChange={(e) => setF({ ...f, formula: e.target.value })} mono placeholder="XAUUSD * USDTRY / 31.1034768" />
            {formula && !formula.error && <div className="mt-1 flex flex-wrap items-center gap-2 px-1 text-[13px] text-ink-2">Kullanılan: {formula.deps?.map((d) => <Badge key={d} tone="info">{d}</Badge>)} {formula.value != null && <span>Şu anki değer: <b className="tabular text-ink">{formula.value.toLocaleString('tr-TR', { maximumFractionDigits: 6 })}</b></span>}</div>}
          </Field>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="px-1 text-[13px] font-semibold text-ink-2">Veri kaynakları</div>
            {!sources.length ? <div className="rounded-2xl bg-surface-2 px-4 py-4 text-[13.5px] text-ink-2">Kod ve sınıf girildikçe uygun sağlayıcılar burada otomatik önerilir. Kaynakları sonra da ekleyebilirsiniz.</div> : (
              <div className="overflow-hidden rounded-2xl bg-surface-2 divide-y divide-line">
                {sources.map((s, i) => (
                  <div key={s.providerId} className="flex items-center gap-3 px-4 py-2.5">
                    <Switch checked={s.on} onChange={(v) => setSources(sources.map((x, j) => (j === i ? { ...x, on: v } : x)))} label={s.providerName} />
                    <div className="min-w-0 flex-1"><div className="truncate text-[14.5px] font-semibold">{s.providerName}</div>{!s.enabled && <div className="text-[12px] text-warn">Sağlayıcı kapalı</div>}</div>
                    <TextInput value={s.providerSymbol} onChange={(e) => setSources(sources.map((x, j) => (j === i ? { ...x, providerSymbol: e.target.value } : x)))} mono className="!h-9 w-40 sm:w-52" />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        <div className="flex items-center justify-between gap-3 rounded-2xl bg-surface-2 px-4 py-3">
          <div><div className="text-[14.5px] font-semibold">Geçmiş verileri doldur</div><div className="text-[12.5px] text-ink-2">Ayarlardaki derinlikte günlük, saatlik ve dakikalık mumlar indirilir.</div></div>
          <Switch checked={backfill} onChange={setBackfill} label="Geçmişi doldur" />
        </div>
      </div>
    </Sheet>
  );
}

// ---- Katalogdan parite ekleme --------------------------------------------------------------
interface CatalogGroup { code: string; name: string; assetClass: string; base: string; quote: string; exchange: string; providers: { id: number; name: string; symbol: string; enabled: boolean }[]; symbolId: number | null }

/**
 * Parite ekle: sağlayıcıların listelerinde (Binance, TCMB…) ve listesi olmayanlarda (Yahoo, TradingView)
 * canlı olarak aranır. Seçilen pariteler bilgileri ve tüm uygun kaynaklarıyla birlikte eklenir.
 */
function CatalogSheet({ open, onClose, onManual, initialProvider = '' }: { open: boolean; onClose: () => void; onManual: () => void; initialProvider?: string }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const confirm = useConfirm();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [cls, setCls] = useState('');
  const [prov, setProv] = useState('');
  const [quote, setQuote] = useState('');
  const [limit, setLimit] = useState(60);
  const [picked, setPicked] = useState<Map<string, CatalogGroup>>(new Map());
  const [backfill, setBackfill] = useState(true);
  useEffect(() => { if (open) { setQ(''); setDebounced(''); setCls(''); setProv(initialProvider); setQuote(''); setPicked(new Map()); setLimit(60); } }, [open, initialProvider]);
  useEffect(() => { const t = setTimeout(() => { setDebounced(q.trim()); setLimit(60); }, 400); return () => clearTimeout(t); }, [q]);
  const facets = useQuery({ queryKey: ['catalog-facets'], queryFn: () => get<any>('/api/catalog/facets'), enabled: open, staleTime: 30_000 });
  const status = useQuery({ queryKey: ['catalog-status'], queryFn: () => get<any[]>('/api/catalog/status'), enabled: open, refetchInterval: (qq) => ((qq.state.data ?? []).some((x: any) => x.status === 'running' || x.status === 'pending') ? 3000 : false) });
  const res = useQuery({
    queryKey: ['catalog-search', debounced, cls, prov, quote, limit],
    queryFn: () => get<{ total: number; items: CatalogGroup[] }>('/api/catalog/search', { q: debounced, class: cls, provider: prov || 0, quote, limit }),
    enabled: open, placeholderData: (prev) => prev, staleTime: 20_000, retry: false,
  });
  // Yahoo/TradingView gibi listesi olmayan kaynaklardan geç gelen arama sonuçları için bir kez daha sor
  useEffect(() => {
    if (!open || debounced.length < 2) return;
    const t = setTimeout(() => void res.refetch(), 3500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, debounced, prov]);
  const done = (r: any) => {
    toast.success(r.created ? `${fmtNum(r.created)} parite eklendi, ${fmtNum(r.sources)} kaynak otomatik bağlandı` : 'Seçilen pariteler zaten ekli');
    void qc.invalidateQueries({ queryKey: ['symbols'] });
    void qc.invalidateQueries({ queryKey: ['catalog-search'] });
    if (r.created === 1 && r.ids?.length === 1) { onClose(); nav(`/pariteler/${r.ids[0]}`); return; }
    setPicked(new Map());
    if (r.created) onClose();
  };
  const add = useMutation({ mutationFn: () => post('/api/catalog/activate', { codes: [...picked.keys()], backfill }), onSuccess: done, onError: (e: ApiError) => toast.error(e.message) });
  const addAll = useMutation({ mutationFn: () => post('/api/catalog/activate', { filter: { q: debounced, class: cls, provider: Number(prov) || 0, quote }, limit: 500, backfill }), onSuccess: done, onError: (e: ApiError) => toast.error(e.message) });

  const items = res.data?.items ?? [];
  const total = res.data?.total ?? 0;
  const empty = facets.data && facets.data.total === 0;
  const syncing = (status.data ?? []).filter((x: any) => x.status === 'running' || x.status === 'pending');
  const filtered = !!(debounced || cls || prov || quote);
  const toggle = (g: CatalogGroup) => setPicked((m) => { const n = new Map(m); if (n.has(g.code)) n.delete(g.code); else n.set(g.code, g); return n; });
  const classOpts = [{ value: '', label: 'Tümü' }, ...(facets.data?.classes ?? []).slice(0, 8).map((c: any) => ({ value: c.id, label: ASSET_CLASS_LABEL[c.id] ?? c.id }))];

  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title="Parite ekle" description="Sağlayıcıların listelerinde arayın. Seçtikleriniz adı, türü ve uygun tüm kaynaklarıyla birlikte eklenir; sembol adı yazmanız gerekmez." size="lg"
      footer={<>
        <label className="mr-auto hidden items-center gap-2 text-[13.5px] text-ink-2 sm:flex"><Switch checked={backfill} onChange={setBackfill} label="Geçmiş verileri indir" />Geçmiş verileri indir</label>
        <Button variant="secondary" onClick={onClose}>Vazgeç</Button>
        <Button disabled={!picked.size} loading={add.isPending} onClick={() => add.mutate()}>{picked.size ? `${fmtNum(picked.size)} pariteyi ekle` : 'Parite seçin'}</Button>
      </>}>
      <div className="flex flex-col gap-3">
        <TextInput leading={I.search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ara: dolar, euro, altın, BTC, THYAO…" autoFocus />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Segmented size="sm" value={cls} onChange={(v) => { setCls(v); setLimit(60); }} options={classOpts} label="Varlık sınıfı" className="max-w-full overflow-x-auto" />
          <div className="grid grid-cols-2 gap-2 sm:ml-auto sm:flex">
            <Select value={prov} onChange={(v) => { setProv(v); setLimit(60); }} placeholder="Tüm sağlayıcılar" className="!h-9 sm:w-44" options={[{ value: '', label: 'Tüm sağlayıcılar' }, ...(facets.data?.providers ?? []).map((p: any) => ({ value: String(p.id), label: p.name, hint: fmtNum(p.n) }))]} />
            <Select value={quote} onChange={(v) => { setQuote(v); setLimit(60); }} placeholder="Karşılık birim" className="!h-9 sm:w-36" options={[{ value: '', label: 'Tüm birimler' }, ...(facets.data?.quotes ?? []).map((x: any) => ({ value: x.id, label: x.id, hint: fmtNum(x.n) }))]} />
          </div>
        </div>
        {!!syncing.length && <div className="flex items-center gap-2 rounded-2xl bg-accent-soft px-4 py-3 text-[13.5px] text-accent-text"><Icon icon={I.loading} size={16} className="animate-spin" />{syncing.map((x: any) => x.name).join(', ')} listesi çekiliyor; sonuçlar birazdan artacak.</div>}
        {empty && !debounced ? (
          <div className="rounded-2xl bg-surface-2 px-4 py-6 text-center text-[14px] text-ink-2">
            Katalog henüz boş. Sağlayıcı eklediğinizde sembol listeleri otomatik çekilir. Yine de Yahoo ve TradingView gibi kaynaklarda arama yapabilirsiniz: yukarıya yazın.
          </div>
        ) : res.isLoading ? <SkeletonList rows={6} /> : res.error ? <div className="rounded-2xl bg-down-soft p-4 text-[14px] text-down">{(res.error as Error).message}</div> : !items.length ? (
          <div className="rounded-2xl bg-surface-2 px-4 py-6 text-center text-[14px] text-ink-2">{debounced ? `"${debounced}" için sonuç yok. Farklı yazmayı deneyin ya da elle ekleyin.` : 'Sonuç yok'}</div>
        ) : (
          <div className="overflow-hidden rounded-2xl bg-surface-2">
            <div className="flex items-center justify-between gap-3 px-4 py-2 text-[12.5px] text-ink-3">
              <span>{fmtNum(total)} sonuç{res.isFetching ? ' · aranıyor…' : ''}</span>
              {filtered && total > 0 && items.some((x) => x.symbolId == null) && <button type="button" className="font-semibold text-accent-text disabled:opacity-50" disabled={addAll.isPending} onClick={async () => {
                if (await confirm({ title: `Filtredeki pariteler eklensin mi?`, message: `Henüz ekli olmayan en fazla 500 parite, kaynaklarıyla birlikte eklenir${backfill ? ' ve geçmiş verileri sırayla indirilir' : ''}.`, confirmText: 'Tümünü ekle' })) addAll.mutate();
              }}>{addAll.isPending ? 'Ekleniyor…' : 'Filtredekilerin tümünü ekle'}</button>}
            </div>
            <div className="max-h-[52vh] divide-y divide-line overflow-y-auto">
              {items.map((g) => {
                const on = picked.has(g.code);
                const added = g.symbolId != null;
                return (
                  <button key={g.code} type="button" onClick={() => (added ? (onClose(), nav(`/pariteler/${g.symbolId}`)) : toggle(g))} className={cn('flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-3/40', on && 'bg-accent-soft')}>
                    {added ? <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-up text-white"><Icon icon={I.check} size={12} stroke={3} /></span>
                      : <span className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2', on ? 'border-accent bg-accent text-white' : 'border-line-strong')}>{on && <Icon icon={I.check} size={12} stroke={3} />}</span>}
                    <Logo name={g.code} size={34} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2"><span className="truncate text-[14.5px] font-bold">{g.code}</span><span className="hidden text-[12px] text-ink-3 sm:inline">{ASSET_CLASS_LABEL[g.assetClass] ?? g.assetClass}{g.exchange && !['BINANCE', 'TCMB', 'FX'].includes(g.exchange) ? ` · ${g.exchange}` : ''}</span></div>
                      <div className="truncate text-[12.5px] text-ink-2">{g.name}</div>
                    </div>
                    <div className="hidden max-w-[42%] truncate text-right text-[12px] text-ink-3 sm:block">{g.providers.map((p) => p.name).join(' · ')}</div>
                    {added ? <Badge tone="good">Ekli</Badge> : <span className="text-[12px] text-ink-3 sm:hidden">{g.providers.length} kaynak</span>}
                  </button>
                );
              })}
            </div>
            {items.length < total && <div className="flex justify-center p-2"><Button size="sm" variant="ghost" loading={res.isFetching} onClick={() => setLimit((l) => Math.min(l + 60, 200))} disabled={limit >= 200}>{limit >= 200 ? 'Daha fazlası için aramayı daraltın' : 'Daha fazla göster'}</Button></div>}
          </div>
        )}
        <label className="flex items-center justify-between gap-3 rounded-2xl bg-surface-2 px-4 py-3 sm:hidden"><span className="text-[14px] font-semibold">Geçmiş verileri indir</span><Switch checked={backfill} onChange={setBackfill} label="Geçmiş verileri indir" /></label>
        <button type="button" className="self-start text-[13.5px] font-semibold text-accent-text" onClick={onManual}>Listede yok mu? Elle veya formülle ekleyin</button>
      </div>
    </Sheet>
  );
}
