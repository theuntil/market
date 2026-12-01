import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { del, get, post, put, patch, ApiError } from '../lib/api';
import { useCan } from '../lib/session';
import { ago, ASSET_CLASS_LABEL, fmtDateTime, fmtNum } from '../lib/format';
import { Badge, Button, Card, Empty, ErrorState, Field, Group, Logo, Menu, NumberInput, PageHeader, Row, Segmented, Select, SettingRow, Skeleton, Status, SYMBOL_STATUS, Switch, TagInput, TextArea, TextInput, cn } from '../ui/core';
import { Icon, I } from '../ui/icons';
import { Sheet, useConfirm } from '../ui/sheet';
import { useForm } from '../ui/savebar';
import { Change, LogoPair, Price } from '../ui/media';
import { SortableList } from '../ui/sortable';
import { CandleChart } from '../ui/candles';
import { PriceHero } from '../ui/pricechart';
import { useLiveQuotes, type LiveNews } from '../lib/live';
import { useMarkets } from '../lib/markets';
import { useAssetClasses, useProviders } from './symbols';
import { LogList } from './logs';

export default function SymbolDetail() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'general';
  const can = useCan();
  const nav = useNavigate();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const q = useQuery({ queryKey: ['symbol', id], queryFn: () => get(`/api/symbols/${id}`), refetchInterval: 8000 });
  const s = q.data;
  const [news, setNews] = useState<LiveNews[]>([]);
  const liveMap = useLiveQuotes(s?.code ? [s.code] : [], (n) => setNews((x) => [n, ...x.filter((y) => y.id !== n.id)].slice(0, 100)));
  const live = s?.code ? liveMap[s.code] : undefined;
  const remove = useMutation({
    mutationFn: () => del(`/api/symbols/${id}`),
    onSuccess: () => { toast.success(`${s.code} silindi`); void qc.invalidateQueries({ queryKey: ['symbols'] }); nav('/pariteler'); },
    onError: (e: ApiError) => toast.error(e.message),
  });

  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!s) return <div className="flex flex-col gap-4"><Skeleton className="h-20 w-2/3" /><Skeleton className="h-72" /></div>;
  const st = SYMBOL_STATUS[s.is_active ? s.live?.status ?? 'waiting' : 'inactive'] ?? SYMBOL_STATUS.waiting;
  const activeSrc = s.live?.active === 'formula' ? 'Formül' : s.sources.find((x: any) => x.provider_id === s.live?.active)?.provider_name;

  return (
    <>
      <PageHeader back="/pariteler" leading={<Logo name={s.code} light={s.logo_light} dark={s.logo_dark} color={s.color} size={56} />}
        title={<span className="flex items-center gap-2.5">{s.code}{s.is_synthetic && <Badge tone="info">Formül</Badge>}</span>}
        subtitle={<span className="flex flex-wrap items-center gap-x-3 gap-y-1">{s.name}<Status tone={st.tone} label={st.label} pulse={st.tone === 'good'} />{activeSrc && <span className="text-ink-3">Kaynak: {activeSrc}</span>}</span>}
        actions={<>
          {can('symbols.edit') && <Menu items={[
            { label: 'Geçmişi doldur', icon: I.download, onSelect: () => setParams({ tab: 'data', backfill: '1' }) },
            'sep',
            { label: 'Pariteyi sil', icon: I.trash, danger: true, disabled: !can('symbols.delete'), onSelect: async () => { if (await confirm({ title: `${s.code} silinsin mi?`, message: 'Kaynak eşlemeleri ve kayıtlı tüm mum geçmişi silinir. API kullanan projelerinizde bu parite artık bulunamaz.', confirmText: 'Sil', danger: true, typeToConfirm: s.code })) remove.mutate(); } },
          ]} />}
        </>} />

      <div className="mb-6"><PriceHero symbolId={s.id} precision={s.price_precision} live={live ?? s.quote} market={s.market ? { ...s.market, type: s.market.id === 'TCMB' ? 'reference' : undefined } : null} liveNews={news} defaultRange={s.asset_class === 'crypto' || s.asset_class === 'forex' || s.asset_class === 'metal' ? '1D' : '1M'}
        title={<div className="mb-1 flex items-center gap-2 text-[13px] text-ink-2"><span>Günlük değişim</span><Change pct={(live ?? s.quote)?.chp} />{(live ?? s.quote)?.t ? <span className="text-ink-3">· {ago((live ?? s.quote).t)}</span> : null}</div>} /></div>

      <div className="mb-6 overflow-x-auto"><Segmented tabs value={tab} onChange={(v) => setParams({ tab: v }, { replace: true })} options={[
        { value: 'general', label: 'Genel' }, { value: 'sources', label: `Kaynaklar${s.is_synthetic ? '' : ` (${s.sources.length})`}` }, { value: 'data', label: 'Grafik ve veri' }, { value: 'logs', label: 'Loglar' },
      ]} /></div>

      {tab === 'general' && <GeneralTab s={s} />}
      {tab === 'sources' && (s.is_synthetic ? <SyntheticInfo s={s} /> : <SourcesTab s={s} />)}
      {tab === 'data' && <DataTab s={s} />}
      {tab === 'logs' && <LogList filter={{ symbol: s.id }} />}
    </>
  );
}

function GeneralTab({ s }: { s: any }) {
  const can = useCan();
  const qc = useQueryClient();
  const classes = useAssetClasses();
  const editable = can('symbols.edit');
  const pick = (x: any) => ({
    code: x.code, name: x.name, short_name: x.short_name, description: x.description, asset_class: x.asset_class, exchange: x.exchange, country: x.country,
    base_asset: x.base_asset, quote_asset: x.quote_asset, currency: x.currency, price_precision: x.price_precision, volume_precision: x.volume_precision,
    min_tick: x.min_tick, timezone: x.timezone, session: x.session, stale_after_seconds: x.stale_after_seconds, logo_light: x.logo_light, logo_dark: x.logo_dark,
    color: x.color, tags: x.tags, keywords: x.keywords, is_active: x.is_active, formula: x.formula, sort: x.sort, market: x.market ?? null, news_auto: x.news_auto ?? true,
  });
  const f = useForm(pick(s), async (v) => { await patch(`/api/symbols/${s.id}`, v); await qc.invalidateQueries({ queryKey: ['symbol', String(s.id)] }); }, { label: `${s.code} değişiklikleri` });
  const v = f.values;
  const [adv, setAdv] = useState(false);
  const markets = useMarkets();
  const detected = s.market?.auto ? s.market?.name : null;
  return (
    <div className="flex flex-col gap-7">
      <Group title="Logo" footer="API'de logo ve logoDark alanlarıyla döner; siteleriniz temaya göre uygun olanı gösterebilir.">
        <div className="p-4"><LogoPair name={v.code} light={v.logo_light} dark={v.logo_dark} color={v.color} onChange={(light, dark) => f.set({ logo_light: light, logo_dark: dark })} /></div>
      </Group>
      <Group title="Kimlik">
        <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2">
          <Field label="Kod" hint="API'de kullanılan benzersiz ad. Değiştirirseniz projelerinizi de güncelleyin." error={f.error('code')}><TextInput value={v.code} onChange={(e) => f.setField('code', e.target.value.toUpperCase())} mono disabled={!editable} /></Field>
          <Field label="Ad" error={f.error('name')}><TextInput value={v.name} onChange={(e) => f.setField('name', e.target.value)} disabled={!editable} /></Field>
          <Field label="Kısa ad" optional><TextInput value={v.short_name} onChange={(e) => f.setField('short_name', e.target.value)} disabled={!editable} /></Field>
          <Field label="Varlık sınıfı"><Select value={v.asset_class} onChange={(x) => f.setField('asset_class', x)} options={(classes.data ?? []).map((c) => ({ value: c.id, label: c.name }))} disabled={!editable} /></Field>
          <Field label="Açıklama" optional className="sm:col-span-2"><TextArea value={v.description} onChange={(e) => f.setField('description', e.target.value)} disabled={!editable} placeholder="Sitelerinizde gösterilebilecek kısa açıklama" /></Field>
        </div>
      </Group>
      <Group title="Piyasa bilgileri">
        <div className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-3">
          <Field label="Baz varlık"><TextInput value={v.base_asset} onChange={(e) => f.setField('base_asset', e.target.value.toUpperCase())} disabled={!editable} /></Field>
          <Field label="Karşılık para"><TextInput value={v.quote_asset} onChange={(e) => f.setField('quote_asset', e.target.value.toUpperCase())} disabled={!editable} /></Field>
          <Field label="Para birimi"><TextInput value={v.currency} onChange={(e) => f.setField('currency', e.target.value.toUpperCase())} disabled={!editable} /></Field>
          <Field label="Borsa"><TextInput value={v.exchange} onChange={(e) => f.setField('exchange', e.target.value.toUpperCase())} disabled={!editable} /></Field>
          <Field label="Ülke"><TextInput value={v.country} onChange={(e) => f.setField('country', e.target.value)} disabled={!editable} /></Field>
          <Field label="Fiyat basamağı"><NumberInput value={v.price_precision} onChange={(x) => f.setField('price_precision', x ?? 2)} min={0} max={12} disabled={!editable} /></Field>
          <Field label="Piyasa" hint="Açılış-kapanış saatleri ve tatiller buradan gelir." className="col-span-2 sm:col-span-3" error={f.error('market')}>
            <Select value={v.market ?? 'AUTO'} onChange={(x) => f.setField('market', x === 'AUTO' ? null : x)} disabled={!editable}
              options={[{ value: 'AUTO', label: `Otomatik${detected ? ` (${detected})` : s.market?.custom ? ' (özel seans)' : ''}` }, ...(markets.data?.items ?? []).map((m) => ({ value: m.id, label: m.name }))]} />
          </Field>
        </div>
      </Group>
      <Group title="Haber eşleştirme" footer="Haber başlığında geçen kelimeler haberi bu pariteye bağlar ve grafikte işaret olarak gösterir. Yalnızca özette geçenler ikincil sayılır (API'de importance=all ile gelir).">
        <SettingRow title="Otomatik anahtar kelimeler" description={(s.autoKeywords ?? []).length ? `Parite adından: ${(s.autoKeywords as string[]).join(', ')}` : 'Bu parite için otomatik kelime üretilmedi; aşağıya kendiniz ekleyin.'}>
          <Switch checked={v.news_auto} onChange={(x) => f.setField('news_auto', x)} disabled={!editable} label="Otomatik anahtar kelimeler" />
        </SettingRow>
        <div className="flex flex-col gap-4 p-4 pt-1">
          <Field label="Anahtar kelimeler"><TagInput value={v.keywords ?? []} onChange={(x) => f.setField('keywords', x)} placeholder="Kelime yazıp Enter'a basın" /></Field>
          <Field label="Etiketler" hint="API'de ?tag= ile filtrelemek için (ör. POPULER, ANASAYFA)"><TagInput value={v.tags ?? []} onChange={(x) => f.setField('tags', x)} upper placeholder="Etiket ekleyin" /></Field>
        </div>
      </Group>
      <Group title="Yayın">
        <SettingRow title="Aktif" description="Kapalıysa veri toplanmaz ve API'de görünmez."><Switch checked={v.is_active} onChange={(x) => f.setField('is_active', x)} disabled={!editable} label="Aktif" /></SettingRow>
        <SettingRow title="Sıralama" description="Listelerde küçük sayı önce gelir."><NumberInput value={v.sort} onChange={(x) => f.setField('sort', x ?? 0)} className="sm:w-32" disabled={!editable} /></SettingRow>
        <SettingRow title="Marka rengi" description="Logo yoksa monogram ve grafiklerde kullanılır.">
          <div className="flex items-center gap-2"><input type="color" value={v.color ?? '#4e54ff'} onChange={(e) => f.setField('color', e.target.value)} className="h-10 w-14 cursor-pointer rounded-xl border-0 bg-transparent" disabled={!editable} aria-label="Renk" />{v.color && <Button size="sm" variant="plain" onClick={() => f.setField('color', null)}>Varsayılan</Button>}</div>
        </SettingRow>
      </Group>
      <div>
        <button type="button" onClick={() => setAdv(!adv)} className="flex items-center gap-1.5 px-4 text-[14px] font-semibold text-accent-text"><Icon icon={adv ? I.up : I.down} size={16} />Gelişmiş ayarlar</button>
        {adv && (
          <Group className="mt-3" footer={<>Seans biçimi: günler@saat aralığı. 1=Pazartesi … 7=Pazar. Ör. BIST: <code className="font-mono">12345@10:00-18:10</code>; 7/24 için <code className="font-mono">24x7</code>. Boş bırakılırsa varlık sınıfının ayarı kullanılır.</>}>
            <SettingRow title="Bayat sayılma süresi" description={`Bu süre boyunca veri gelmezse yedek kaynağa geçilir. Sınıf varsayılanı: ${s.classInfo?.stale_after_seconds ?? '—'} sn`}><NumberInput value={v.stale_after_seconds} onChange={(x) => f.setField('stale_after_seconds', x)} suffix="sn" placeholder="Sınıf varsayılanı" disabled={!editable} /></SettingRow>
            <SettingRow title="Saat dilimi" description={`Günlük mum sınırı. Sınıf varsayılanı: ${s.classInfo?.timezone ?? '—'}`}><TextInput value={v.timezone ?? ''} onChange={(e) => f.setField('timezone', e.target.value || null)} placeholder="Europe/Istanbul" disabled={!editable} /></SettingRow>
            <SettingRow title="İşlem seansı" description={`Sınıf varsayılanı: ${s.classInfo?.session ?? '—'}`} error={f.error('session')}><TextInput value={v.session ?? ''} onChange={(e) => f.setField('session', e.target.value || null)} mono placeholder="12345@09:30-16:00" disabled={!editable} /></SettingRow>
            <SettingRow title="Hacim basamağı"><NumberInput value={v.volume_precision} onChange={(x) => f.setField('volume_precision', x ?? 2)} min={0} max={12} disabled={!editable} /></SettingRow>
            <SettingRow title="En küçük fiyat adımı" description="Boşsa basamak sayısından hesaplanır."><NumberInput value={v.min_tick} onChange={(x) => f.setField('min_tick', x)} disabled={!editable} /></SettingRow>
          </Group>
        )}
      </div>
    </div>
  );
}

function SyntheticInfo({ s }: { s: any }) {
  const qc = useQueryClient();
  const f = useForm({ formula: s.formula ?? '' }, async (v) => { await patch(`/api/symbols/${s.id}`, v); await qc.invalidateQueries({ queryKey: ['symbol', String(s.id)] }); }, { label: 'Formül değişikliği' });
  return (
    <div className="flex flex-col gap-6">
      <Group title="Formül" footer="Bu parite bir sağlayıcıdan gelmez; formüldeki paritelerin canlı fiyatlarından her değişimde yeniden hesaplanır. Geçmiş mumlar da bağımlı paritelerin mumlarından üretilir.">
        <div className="p-4"><Field error={f.error('formula')}><TextInput value={f.values.formula} onChange={(e) => f.setField('formula', e.target.value)} mono /></Field></div>
      </Group>
      {s.live?.error && <div className="rounded-2xl bg-down-soft p-4 text-[14px] text-down">{s.live.error}</div>}
    </div>
  );
}

// ---- Kaynaklar ---------------------------------------------------------------------
interface Src { providerId: number; providerName: string; providerSymbol: string; enabled: boolean; transform: { invert?: boolean; multiply?: number; divide?: number }; kind?: string; mode?: string; providerEnabled?: boolean; logo?: string | null }

function SourcesTab({ s }: { s: any }) {
  const can = useCan();
  const qc = useQueryClient();
  const editable = can('symbols.edit');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const initial = {
    customPriority: s.custom_priority as boolean,
    sources: s.sources.map((x: any): Src => ({ providerId: x.provider_id, providerName: x.provider_name, providerSymbol: x.provider_symbol, enabled: x.enabled, transform: x.transform ?? {}, kind: x.provider_kind, mode: x.provider_mode, providerEnabled: x.provider_enabled, logo: x.provider_logo })),
  };
  const f = useForm(initial, async (v) => {
    await put(`/api/symbols/${s.id}/sources`, { customPriority: v.customPriority, sources: v.sources.map((x: Src) => ({ providerId: x.providerId, providerSymbol: x.providerSymbol, enabled: x.enabled, transform: x.transform })) });
    await qc.invalidateQueries({ queryKey: ['symbol', String(s.id)] });
  }, { label: 'Kaynak değişiklikleri' });
  const autoFind = useMutation({
    mutationFn: () => post<{ added: number }>(`/api/symbols/${s.id}/auto-sources`),
    onSuccess: async (r) => { toast[r.added ? 'success' : 'info'](r.added ? `${r.added} kaynak eklendi` : 'Eklenecek yeni kaynak bulunamadı'); await qc.invalidateQueries({ queryKey: ['symbol', String(s.id)] }); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const live = new Map<number, any>((s.live?.sources ?? []).map((x: any) => [x.pid, x]));
  const list: Src[] = f.values.sources;
  const setList = (next: Src[]) => f.set({ sources: next });

  return (
    <div className="flex flex-col gap-6">
      <Group>
        <SettingRow title="Bu pariteye özel sıralama" description={f.values.customPriority ? 'Aşağıdaki sıra kullanılır. Sürükleyerek değiştirin.' : 'Genel sağlayıcı sırası kullanılıyor (Sağlayıcılar sayfası). Özel sıra için açın veya sürükleyin.'}>
          <Switch checked={f.values.customPriority} onChange={(x) => f.set({ customPriority: x })} disabled={!editable} label="Özel sıralama" />
        </SettingRow>
      </Group>
      <Group title="Veri kaynakları" action={editable && <div className="flex gap-1"><Button size="sm" variant="ghost" icon={I.zap} loading={autoFind.isPending} disabled={f.dirty} onClick={() => autoFind.mutate()}>Otomatik bul</Button><Button size="sm" variant="ghost" icon={I.add} onClick={() => setAdding(true)}>Kaynak ekle</Button></div>}
        footer="Üstteki kaynak öncelikli kullanılır. Veri gelmezse sıradakine geçilir; öncelikli kaynak toparlanınca geri dönülür.">
        {!list.length ? <div className="px-4 py-8 text-center text-[14px] text-ink-2">Bu paritenin henüz bir kaynağı yok. Kaynak ekleyin.</div> : (
          <SortableList items={list} getId={(x) => x.providerId} disabled={!editable} onChange={(next) => f.set({ sources: next, customPriority: true })} render={(x, i, handle) => {
            const l = live.get(x.providerId);
            const isActive = s.live?.active === x.providerId;
            return (
              <div className={cn('flex items-center gap-2 px-2 py-2.5 sm:px-3', i > 0 && 'border-t border-line')}>
                {handle}
                <span className="w-5 text-center text-[13px] font-bold text-ink-3 tabular">{i + 1}</span>
                <Logo name={x.providerName} light={x.logo} size={34} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2"><span className="truncate text-[14.5px] font-semibold">{x.providerName}</span>{isActive && <Badge tone="good">Aktif</Badge>}{x.providerEnabled === false && <Badge tone="warn">Sağlayıcı kapalı</Badge>}</div>
                  <div className="truncate text-[12.5px] text-ink-2">
                    <span className="font-mono">{x.providerSymbol}</span>
                    {l ? <span className="ml-2">{l.fresh ? 'veri alıyor' : 'sessiz'} · {ago(l.lastAt)} · {fmtNum(l.price, s.price_precision)}</span> : <span className="ml-2 text-ink-3">henüz veri yok</span>}
                    {(x.transform.invert || x.transform.multiply || x.transform.divide) && <span className="ml-2 text-accent-text">dönüşüm var</span>}
                  </div>
                </div>
                <Switch checked={x.enabled} onChange={(v) => setList(list.map((y, j) => (j === i ? { ...y, enabled: v } : y)))} disabled={!editable} label="Kaynak açık" />
                {editable && <Menu items={[
                  { label: 'Düzenle', icon: I.edit, onSelect: () => setEditing(i) },
                  { label: 'Kaldır', icon: I.trash, danger: true, onSelect: () => setList(list.filter((_, j) => j !== i)) },
                ]} />}
              </div>
            );
          }} />
        )}
      </Group>
      <AddSourceSheet open={adding} onClose={() => setAdding(false)} symbol={s} existing={list.map((x) => x.providerId)} onAdd={(x) => setList([...list, x])} />
      {editing != null && list[editing] && <EditSourceSheet src={list[editing]} onClose={() => setEditing(null)} onSave={(x) => { setList(list.map((y, j) => (j === editing ? x : y))); setEditing(null); }} />}
    </div>
  );
}

function AddSourceSheet({ open, onClose, symbol, existing, onAdd }: { open: boolean; onClose: () => void; symbol: any; existing: number[]; onAdd: (s: Src) => void }) {
  const providers = useProviders();
  const [pid, setPid] = useState('');
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [manual, setManual] = useState('');
  const [showManual, setShowManual] = useState(false);
  useEffect(() => { if (open) { setPid(''); setQ(''); setDebounced(''); setManual(''); setShowManual(false); } }, [open]);
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 400); return () => clearTimeout(t); }, [q]);
  const prov = providers.data?.find((p) => String(p.id) === pid);
  const opts = useQuery({
    queryKey: ['source-options', symbol.id, pid, debounced],
    queryFn: () => get<{ suggestion: any; items: any[] }>(`/api/symbols/${symbol.id}/source-options`, { provider: pid, q: debounced }),
    enabled: open && !!pid, staleTime: 60_000, retry: false,
  });
  const add = (providerSymbol: string) => {
    if (!prov) return;
    onAdd({ providerId: prov.id, providerName: prov.name, providerSymbol, enabled: true, transform: {}, providerEnabled: prov.enabled, logo: prov.logo_light });
    onClose();
  };
  const available = (providers.data ?? []).filter((p) => !existing.includes(p.id));
  const items = opts.data?.items ?? [];
  const sugg = opts.data?.suggestion;
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title="Kaynak ekle" description={`${symbol.code} için sağlayıcı seçin; uygun semboller listelenir, adını bilmeniz gerekmez.`} size="md">
      <div className="flex flex-col gap-4">
        <Field label="Sağlayıcı"><Select value={pid} onChange={(v) => { setPid(v); setQ(''); setShowManual(false); }} placeholder="Sağlayıcı seçin" options={available.map((p) => ({ value: String(p.id), label: p.name, hint: p.enabled ? undefined : 'Kapalı' }))} /></Field>
        {!available.length && <div className="rounded-2xl bg-surface-2 px-4 py-4 text-[13.5px] text-ink-2">Tüm sağlayıcılar bu pariteye zaten bağlı.</div>}
        {prov && (
          <>
            <TextInput leading={I.search} value={q} onChange={(e) => setQ(e.target.value)} placeholder={`${prov.name} içinde ara (boşsa ${symbol.code} aranır)`} />
            {opts.isLoading ? <SkeletonRows /> : opts.error ? <div className="rounded-2xl bg-down-soft p-4 text-[14px] text-down">{(opts.error as Error).message}</div> : (
              <div className="max-h-[44vh] overflow-y-auto rounded-2xl bg-surface-2 divide-y divide-line">
                {sugg && !items.some((x) => x.symbol === sugg.providerSymbol) && (
                  <button type="button" onClick={() => add(sugg.providerSymbol)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-3/40">
                    <div className="min-w-0 flex-1"><div className="font-mono text-[14px] font-semibold">{sugg.providerSymbol}</div><div className="text-[12.5px] text-ink-2">Sağlayıcının sembol kuralına göre önerildi</div></div>
                    <Badge tone="info">Öneri</Badge>
                  </button>
                )}
                {items.map((x) => (
                  <button key={x.symbol} type="button" onClick={() => add(x.symbol)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-3/40">
                    <div className="min-w-0 flex-1"><div className="truncate font-mono text-[14px] font-semibold">{x.symbol}</div><div className="truncate text-[12.5px] text-ink-2">{x.name}{x.exchange ? ` · ${x.exchange}` : ''}</div></div>
                    {x.exact ? <Badge tone="good">Eşleşiyor</Badge> : <span className="font-mono text-[12px] text-ink-3">{x.code}</span>}
                  </button>
                ))}
                {!items.length && !sugg && <div className="px-4 py-6 text-center text-[13.5px] text-ink-2">{prov.name} içinde sonuç bulunamadı. Başka bir arama deneyin.</div>}
              </div>
            )}
            {!showManual ? <button type="button" className="self-start text-[13.5px] font-semibold text-accent-text" onClick={() => setShowManual(true)}>Listede yok mu? Sembolü elle yazın</button> : (
              <div className="flex gap-2">
                <TextInput value={manual} onChange={(e) => setManual(e.target.value)} mono placeholder={prov.template?.symbolHint} className="flex-1" />
                <Button disabled={!manual.trim()} onClick={() => add(manual.trim())}>Ekle</Button>
              </div>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}

function SkeletonRows() {
  return <div className="flex flex-col gap-2"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>;
}

function EditSourceSheet({ src, onClose, onSave }: { src: Src; onClose: () => void; onSave: (s: Src) => void }) {
  const [x, setX] = useState<Src>(src);
  return (
    <Sheet open onOpenChange={(v) => !v && onClose()} title={src.providerName} size="sm" footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button onClick={() => onSave(x)}>Tamam</Button></>}>
      <div className="flex flex-col gap-4">
        <Field label="Sağlayıcıdaki sembol"><TextInput value={x.providerSymbol} onChange={(e) => setX({ ...x, providerSymbol: e.target.value })} mono /></Field>
        <div className="rounded-2xl bg-surface-2 p-4">
          <div className="mb-3 text-[14px] font-semibold">Değer dönüşümü</div>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3"><div><div className="text-[14px] font-medium">Ters çevir (1 / fiyat)</div><div className="text-[12.5px] text-ink-2">Sağlayıcı TRY/USD veriyorsa USD/TRY için</div></div><Switch checked={!!x.transform.invert} onChange={(v) => setX({ ...x, transform: { ...x.transform, invert: v } })} label="Ters çevir" /></div>
            <Field label="Çarp" optional><NumberInput value={x.transform.multiply ?? null} onChange={(v) => setX({ ...x, transform: { ...x.transform, multiply: v ?? undefined } })} /></Field>
            <Field label="Böl" optional hint="Ör. 100 birim üzerinden gelen fiyatlar için 100"><NumberInput value={x.transform.divide ?? null} onChange={(v) => setX({ ...x, transform: { ...x.transform, divide: v ?? undefined } })} /></Field>
          </div>
        </div>
      </div>
    </Sheet>
  );
}

// ---- Grafik ve veri ------------------------------------------------------------------
const RES = [{ value: '1m', label: '1 dk' }, { value: '15m', label: '15 dk' }, { value: '1h', label: '1 sa' }, { value: '4h', label: '4 sa' }, { value: '1d', label: '1 gün' }, { value: '1w', label: '1 hf' }];

const HSTATUS: Record<string, { tone: 'good' | 'info' | 'neutral' | 'bad' | 'muted'; label: string }> = {
  ok: { tone: 'good', label: 'Tamam' }, partial: { tone: 'info', label: 'Kaynak sınırında' }, queued: { tone: 'info', label: 'İndiriliyor' },
  pending: { tone: 'neutral', label: 'Sırada' }, failed: { tone: 'bad', label: 'Yeniden denenecek' }, unsupported: { tone: 'muted', label: 'Kaynak vermiyor' },
};

function DataTab({ s }: { s: any }) {
  const [res, setRes] = useState('1h');
  const qc = useQueryClient();
  const check = useMutation({
    mutationFn: () => post('/api/history/check', { ids: [s.id] }),
    onSuccess: () => { toast.success('Eksik geçmiş kontrol ediliyor; gerekirse indirme başlar'); setTimeout(() => void qc.invalidateQueries({ queryKey: ['symbol', String(s.id)] }), 4000); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const [params, setParams] = useSearchParams();
  const can = useCan();
  const candles = useQuery({ queryKey: ['candles', s.id, res], queryFn: () => get(`/api/symbols/${s.id}/candles`, { res, limit: 400 }), refetchInterval: 15_000 });
  const open = params.get('backfill') === '1';
  return (
    <div className="flex flex-col gap-6">
      <Card>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3"><h2 className="text-[16px] font-bold">Mum grafiği</h2><Segmented size="sm" value={res} onChange={setRes} options={RES} /></div>
        {candles.isLoading ? <Skeleton className="h-[340px]" /> : candles.data?.length ? <CandleChart bars={candles.data} precision={s.price_precision} /> :
          <div className="flex h-[300px] flex-col items-center justify-center gap-2 text-center text-[14px] text-ink-2"><Icon icon={I.candle} size={28} className="text-ink-3" />Bu çözünürlükte kayıtlı mum yok.{can('symbols.edit') && <Button size="sm" variant="secondary" className="mt-2" onClick={() => setParams({ tab: 'data', backfill: '1' })}>Geçmişi doldur</Button>}</div>}
      </Card>
      <Group title="Kayıtlı veri" footer="Geçmiş koruyucu eksik geçmişi ve kesinti boşluklarını kendiliğinden tamamlar. Kaynağın veremediği eski tarihler bir kez denendikten sonra tekrar istenmez."
        action={can('symbols.edit') && <div className="flex flex-wrap justify-end gap-1">
          <Button size="sm" variant="ghost" icon={I.sync} loading={check.isPending} onClick={() => check.mutate()} aria-label="Eksikleri tamamla"><span className="hidden sm:inline">Eksikleri tamamla</span><span className="sm:hidden">Tamamla</span></Button>
          <Button size="sm" variant="ghost" icon={I.download} onClick={() => setParams({ tab: 'data', backfill: '1' })} aria-label="Geçmişi doldur"><span className="hidden sm:inline">Geçmişi doldur</span><span className="sm:hidden">Doldur</span></Button>
        </div>}>
        {(['1d', '1h', '1m'] as const).map((r) => {
          const c = s.coverage?.[r];
          const h = (s.history ?? []).find((x: any) => x.resolution === r);
          const hs = h ? HSTATUS[h.status] ?? HSTATUS.pending : null;
          return <Row key={r} title={<span className="flex items-center gap-2">{r === '1d' ? 'Günlük mumlar' : r === '1h' ? 'Saatlik mumlar' : 'Dakikalık mumlar'}{hs && <Badge tone={hs.tone}>{hs.label}</Badge>}</span>}
            subtitle={<>{c?.count ? `${fmtDateTime(c.first)} – ${fmtDateTime(c.last)}` : 'Kayıt yok'}{h?.last_error && h.status !== 'ok' ? <span className="text-ink-3"> · {h.last_error}</span> : null}</>}
            trailing={<span className="tabular font-semibold text-ink">{fmtNum(c?.count ?? 0)}</span>} />;
        })}
      </Group>
      <Group title="Geçmiş doldurma işleri">
        {!s.jobs.length ? <div className="px-4 py-6 text-center text-[14px] text-ink-2">Henüz iş yok.</div> : s.jobs.map((j: any) => <JobRow key={j.id} j={j} />)}
      </Group>
      <BackfillSheet open={open} symbol={s} onClose={() => setParams({ tab: 'data' })} />
    </div>
  );
}

function JobRow({ j }: { j: any }) {
  const qc = useQueryClient();
  const tone = j.status === 'done' ? 'good' : j.status === 'failed' ? 'bad' : j.status === 'running' ? 'info' : j.status === 'cancelled' ? 'muted' : 'warn';
  const label = { done: 'Tamamlandı', failed: 'Başarısız', running: 'Çalışıyor', queued: 'Sırada', cancelled: 'İptal' }[j.status as string] ?? j.status;
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-[14.5px] font-semibold">{{ '1d': 'Günlük', '1h': 'Saatlik', '1m': 'Dakikalık' }[j.resolution as string] ?? j.resolution} <Status tone={tone as any} label={label} pulse={j.status === 'running'} />{j.reason === 'gap' && <Badge tone="neutral">Boşluk onarımı</Badge>}</div>
        <div className="truncate text-[12.5px] text-ink-2">{fmtDateTime(j.from_ts)} – {fmtDateTime(j.to_ts)} · {fmtNum(j.rows)} mum{j.error ? ` · ${j.error}` : ''}</div>
        {j.status === 'running' && <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-2"><div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.round(j.progress * 100)}%` }} /></div>}
      </div>
      {['queued', 'running'].includes(j.status) && <Button size="sm" variant="plain" onClick={async () => { await post(`/api/backfills/${j.id}/cancel`); void qc.invalidateQueries({ queryKey: ['symbol'] }); }}>İptal</Button>}
    </div>
  );
}

function BackfillSheet({ open, onClose, symbol }: { open: boolean; onClose: () => void; symbol: any }) {
  const qc = useQueryClient();
  const [res, setRes] = useState<string[]>(['1d']);
  const [days, setDays] = useState<number | null>(3650);
  const run = useMutation({
    mutationFn: () => post(`/api/symbols/${symbol.id}/backfill`, { resolutions: res, days }),
    onSuccess: () => { toast.success('Geçmiş doldurma başlatıldı'); void qc.invalidateQueries({ queryKey: ['symbol', String(symbol.id)] }); onClose(); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const toggle = (r: string) => setRes(res.includes(r) ? res.filter((x) => x !== r) : [...res, r]);
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title="Geçmişi doldur" description="Kaynaklar öncelik sırasıyla denenir; biri veremezse sıradakinden alınır. Var olan mumların üzerine yazılır." size="sm"
      footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button disabled={!res.length || !days} loading={run.isPending} onClick={() => run.mutate()}>Başlat</Button></>}>
      <div className="flex flex-col gap-4">
        <div className="overflow-hidden rounded-2xl bg-surface-2 divide-y divide-line">
          {[['1d', 'Günlük mumlar', 'Onlarca yıl geriye gidebilir'], ['1h', 'Saatlik mumlar', 'Genelde 1-2 yıl'], ['1m', 'Dakikalık mumlar', 'Sağlayıcıya göre günler-haftalar']].map(([r, t, d]) => (
            <div key={r} className="flex items-center justify-between gap-3 px-4 py-3"><div><div className="text-[14.5px] font-semibold">{t}</div><div className="text-[12.5px] text-ink-2">{d}</div></div><Switch checked={res.includes(r)} onChange={() => toggle(r)} label={t} /></div>
          ))}
        </div>
        <Field label="Kaç gün geriye" hint="Sağlayıcının verebildiğinden fazlası istenirse olabildiğince geriye gidilir."><NumberInput value={days} onChange={setDays} min={1} max={36500} suffix="gün" /></Field>
        <div className="flex flex-wrap gap-2">{[[7, '1 hafta'], [30, '1 ay'], [365, '1 yıl'], [1825, '5 yıl'], [3650, '10 yıl']].map(([d, l]) => <Button key={d} size="sm" variant={days === d ? 'primary' : 'secondary'} onClick={() => setDays(d as number)}>{l}</Button>)}</div>
      </div>
    </Sheet>
  );
}
