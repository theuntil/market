import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { del, get, patch, post, put, ApiError } from '../lib/api';
import { useCan } from '../lib/session';
import { ago, fmtCompact, fmtNum } from '../lib/format';
import { Badge, Button, Card, ErrorState, Field, Group, Logo, Menu, NumberInput, PageHeader, Row, Segmented, SettingRow, Skeleton, Status, SYMBOL_STATUS, Switch, TextArea, TextInput, cn } from '../ui/core';
import { Icon, I } from '../ui/icons';
import { Sheet, SecretReveal, useConfirm } from '../ui/sheet';
import { useForm } from '../ui/savebar';
import { LogoPair } from '../ui/media';
import { TimeChart } from '../ui/charts';
import { FieldInput, PRICING_LABEL, TestResult, providerTone } from './providers';
import { LogList } from './logs';

export default function ProviderDetail() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'general';
  const can = useCan();
  const nav = useNavigate();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const q = useQuery({ queryKey: ['provider', id], queryFn: () => get(`/api/providers/${id}`), refetchInterval: 5000 });
  const p = q.data;
  const remove = useMutation({
    mutationFn: () => del(`/api/providers/${id}`),
    onSuccess: () => { toast.success('Sağlayıcı silindi'); void qc.invalidateQueries({ queryKey: ['providers'] }); nav('/saglayicilar'); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => patch(`/api/providers/${id}`, { enabled }),
    onSuccess: (_, enabled) => { toast.success(enabled ? 'Sağlayıcı açıldı' : 'Sağlayıcı kapatıldı'); void qc.invalidateQueries({ queryKey: ['provider', id] }); void qc.invalidateQueries({ queryKey: ['providers'] }); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!p) return <div className="flex flex-col gap-4"><Skeleton className="h-20 w-2/3" /><Skeleton className="h-64" /></div>;
  const t = providerTone({ ...p, status: p.status });

  return (
    <>
      <PageHeader back="/saglayicilar" leading={<Logo name={p.name} light={p.logo_light} dark={p.logo_dark} color={p.template?.color} size={56} rounded="xl" />}
        title={p.name}
        subtitle={<span className="flex flex-wrap items-center gap-x-3 gap-y-1"><Status tone={t.tone} label={t.label} pulse={t.tone === 'good'} />{p.template && <span className="text-ink-3">{p.template.name}</span>}{p.mode === 'fallback' && <Badge tone="neutral">Yalnızca yedek</Badge>}</span>}
        actions={can('providers.edit') && <>
          <div className="flex items-center gap-2.5 rounded-full bg-surface px-4 py-1.5"><span className="text-[14px] font-semibold">{p.enabled ? 'Açık' : 'Kapalı'}</span><Switch checked={p.enabled} onChange={(v) => toggle.mutate(v)} label="Sağlayıcıyı aç/kapat" /></div>
          <Menu items={[{ label: 'Sağlayıcıyı sil', icon: I.trash, danger: true, onSelect: async () => { if (await confirm({ title: `${p.name} silinsin mi?`, message: `Bu sağlayıcıya bağlı ${p.counts.total} kaynak eşlemesi de silinir. Pariteler diğer kaynaklardan beslenmeye devam eder.`, confirmText: 'Sil', danger: true, typeToConfirm: p.name })) remove.mutate(); } }]} />
        </>} />

      <div className="mb-6 overflow-x-auto"><Segmented tabs value={tab} onChange={(v) => setParams({ tab: v }, { replace: true })} options={[
        { value: 'general', label: 'Genel' }, { value: 'connection', label: 'Bağlantı' }, { value: 'symbols', label: `Pariteler (${p.counts.total})` }, { value: 'test', label: 'Test' }, { value: 'logs', label: 'Loglar' },
      ]} /></div>

      {tab === 'general' && <General p={p} />}
      {tab === 'connection' && <Connection p={p} />}
      {tab === 'symbols' && <Symbols p={p} />}
      {tab === 'test' && <TestTab p={p} />}
      {tab === 'logs' && <LogList filter={{ provider: p.id }} />}
    </>
  );
}

function General({ p }: { p: any }) {
  const qc = useQueryClient();
  const can = useCan();
  const st = p.status;
  const f = useForm({ name: p.name, description: p.description, logo_light: p.logo_light, logo_dark: p.logo_dark, website: p.website ?? '', mode: p.mode, delay_seconds: p.delay_seconds, license_note: p.license_note },
    async (v) => { await patch(`/api/providers/${p.id}`, v); await qc.invalidateQueries({ queryKey: ['provider', String(p.id)] }); await qc.invalidateQueries({ queryKey: ['providers'] }); }, { label: `${p.name} değişiklikleri` });
  const v = f.values;
  const metrics = useMemo(() => {
    const m = new Map<number, any>();
    for (const r of p.metrics ?? []) { const t = new Date(r.ts).getTime(); if (!m.has(t)) m.set(t, { t }); m.get(t)[r.name.replace('provider.', '')] = Number(r.value); }
    return [...m.values()];
  }, [p.metrics]);
  const editable = can('providers.edit');
  return (
    <div className="flex flex-col gap-7">
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Card><div className="text-[13px] font-semibold text-ink-2">Sağlık</div><div className={cn('mt-2 text-[26px] font-extrabold tabular', !st ? '' : st.health >= 80 ? 'text-up' : st.health >= 50 ? 'text-warn' : 'text-down')}>{st ? `%${st.health}` : '—'}</div><div className="text-[12.5px] text-ink-3">{st?.lastOkAt ? `Son başarılı: ${ago(st.lastOkAt)}` : 'Henüz veri yok'}</div></Card>
        <Card><div className="text-[13px] font-semibold text-ink-2">Gecikme</div><div className="mt-2 text-[26px] font-extrabold tabular">{st?.latencyMs ? `${st.latencyMs} ms` : '—'}</div><div className="text-[12.5px] text-ink-3">Ortalama yanıt süresi</div></Card>
        <Card><div className="text-[13px] font-semibold text-ink-2">İstek</div><div className="mt-2 text-[26px] font-extrabold tabular">{st ? fmtCompact(st.requests) : '—'}</div><div className="text-[12.5px] text-ink-3">{st ? `${fmtNum(st.errors)} hata · bugün ${fmtNum(st.dayCount)}` : ' '}</div></Card>
        <Card><div className="text-[13px] font-semibold text-ink-2">Kapsam</div><div className="mt-2 text-[26px] font-extrabold tabular">{fmtNum(p.counts.enabled)}</div><div className="text-[12.5px] text-ink-3">{st ? `${st.stream} akışta · ${st.poll} yoklamada` : 'parite eşlemesi'}</div></Card>
      </div>
      {st?.lastError && <div className="flex gap-3 rounded-2xl bg-down-soft p-4 text-[14px]"><Icon icon={I.alert} size={20} className="shrink-0 text-down" /><div><div className="font-semibold text-down">Son hata · {ago(st.lastErrorAt)}</div><div className="mt-0.5 break-words text-ink-2">{st.lastError}</div></div></div>}
      {st?.message && <div className="px-1 text-[13.5px] text-ink-2">{st.message}</div>}
      <Card>
        <div className="mb-3 flex items-baseline justify-between"><h2 className="text-[16px] font-bold">Son 24 saatte gelen fiyatlar</h2><span className="text-[12.5px] text-ink-3">dakikalık</span></div>
        <TimeChart data={metrics} series={[{ key: 'ticks', label: 'Fiyat' }, { key: 'errors', label: 'Hata', slot: 7 }]} height={180} kind="line" />
      </Card>
      <Group title="Görünüm">
        <div className="flex flex-col gap-4 p-4">
          <LogoPair name={v.name} light={v.logo_light} dark={v.logo_dark} color={p.template?.color} onChange={(light, dark) => f.set({ logo_light: light, logo_dark: dark })} />
          <Field label="Ad"><TextInput value={v.name} onChange={(e) => f.setField('name', e.target.value)} disabled={!editable} /></Field>
          <Field label="Açıklama" optional><TextArea value={v.description} onChange={(e) => f.setField('description', e.target.value)} disabled={!editable} /></Field>
          <Field label="Web sitesi" optional error={f.error('website')}><TextInput value={v.website} onChange={(e) => f.setField('website', e.target.value)} disabled={!editable} placeholder="https://" inputMode="url" /></Field>
        </div>
      </Group>
      <Group title="Davranış">
        <SettingRow title="Çalışma şekli" description={v.mode === 'always' ? 'Eşlenen tüm pariteler için sürekli veri alır; yedeğe anında geçilir.' : 'Yalnızca üstteki kaynaklar veri veremediğinde devreye girer.'}>
          <Segmented value={v.mode} onChange={(x) => f.setField('mode', x)} options={[{ value: 'always', label: 'Sürekli' }, { value: 'fallback', label: 'Yedek' }]} />
        </SettingRow>
        <SettingRow title="Yayın gecikmesi" description="Lisans gereği gecikmeli dağıtım (ör. BIST için 900 sn). 0: gecikme yok."><NumberInput value={v.delay_seconds} onChange={(x) => f.setField('delay_seconds', x ?? 0)} suffix="sn" min={0} max={86400} disabled={!editable} /></SettingRow>
      </Group>
      <Group title="Lisans notu" footer="Bu verinin dağıtım koşullarını kendiniz için not edin (yalnızca panelde görünür).">
        <div className="p-4"><TextArea value={v.license_note} onChange={(e) => f.setField('license_note', e.target.value)} disabled={!editable} placeholder="Ör. yalnızca kendi sitelerimizde kullanım; ticari dağıtım için lisans gerekli" /></div>
      </Group>
      {p.template && (
        <Group title="Şablon bilgisi">
          <Row title="Fiyatlandırma" trailing={PRICING_LABEL[p.template.pricing]} />
          <Row title="Yetenekler" trailing={<span className="flex flex-wrap justify-end gap-1">{p.template.capabilities.quotes && <Badge>Anlık fiyat</Badge>}{p.template.capabilities.stream && <Badge tone="info">Canlı akış</Badge>}{p.template.capabilities.candles.map((c: string) => <Badge key={c}>{c} mum</Badge>)}</span>} />
          {p.template.docsUrl && <Row title="Dokümantasyon" trailing={<a href={p.template.docsUrl} target="_blank" rel="noreferrer" className="font-semibold text-accent-text">Aç</a>} />}
        </Group>
      )}
    </div>
  );
}

function Connection({ p }: { p: any }) {
  const qc = useQueryClient();
  const can = useCan();
  const tpl = p.template;
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [token, setToken] = useState<string | null>(null);
  const saveCreds = useMutation({
    mutationFn: (body: any) => put(`/api/providers/${p.id}/credentials`, body),
    onSuccess: (r: any) => { toast.success('Bağlantı bilgileri güncellendi'); setCreds({}); if (r.generatedToken) setToken(r.generatedToken); void qc.invalidateQueries({ queryKey: ['provider', String(p.id)] }); },
    onError: (e: ApiError) => { if (e.code !== 'SUDO_CANCELLED') toast.error(e.message); },
  });
  const f = useForm({ config: p.config ?? {}, spec: p.spec ? JSON.stringify(p.spec, null, 2) : '' }, async (v) => {
    let spec: any = undefined;
    if (p.kind === 'generic') { try { spec = JSON.parse(v.spec); } catch { throw Object.assign(new Error('Tarif geçerli JSON değil'), { code: 'BAD' }); } }
    await patch(`/api/providers/${p.id}`, { config: v.config, ...(spec ? { spec } : {}) });
    await qc.invalidateQueries({ queryKey: ['provider', String(p.id)] });
  }, { label: 'Bağlantı ayarları' });
  const cfg = f.values.config;
  const setCfg = (k: string, val: any) => f.set({ config: { ...cfg, [k]: val } });
  const rate = cfg.rate ?? {};
  const defaults = tpl?.defaults;
  const dirtyCreds = Object.values(creds).some((x) => x);
  return (
    <div className="flex flex-col gap-7">
      {tpl?.credentialFields?.length > 0 && p.kind !== 'push' && (
        <Group title="Bağlantı bilgileri" footer="Kayıtlı değerler gösterilmez; yalnızca değiştirilebilir. Değişiklik için şifreniz sorulur.">
          <div className="flex flex-col gap-4 p-4">
            {tpl.credentialFields.map((fd: any) => <Field key={fd.key} label={fd.label} hint={fd.help} optional={!fd.required}><FieldInput f={fd} value={creds[fd.key]} set={!!p.credentials_hint?.[fd.key]} hint={p.credentials_hint?.[fd.key]} onChange={(val) => setCreds({ ...creds, [fd.key]: val })} /></Field>)}
            {can('providers.secrets') && <div className="flex justify-end"><Button disabled={!dirtyCreds} loading={saveCreds.isPending} onClick={() => saveCreds.mutate({ credentials: Object.fromEntries(Object.entries(creds).filter(([, x]) => x)) })}>Bilgileri kaydet</Button></div>}
          </div>
        </Group>
      )}
      {p.kind === 'push' && (
        <Group title="Gönderim belirteci" footer="Yeni belirteç üretilirse eskisi hemen geçersiz olur; botunuzu güncelleyin.">
          <Row title="Kayıtlı belirteç" subtitle={<span className="font-mono">{p.credentials_hint?.token ?? '—'}</span>} trailing={can('providers.secrets') && <Button size="sm" variant="secondary" loading={saveCreds.isPending} onClick={() => saveCreds.mutate({ credentials: {}, regenerateToken: true })}>Yenisini üret</Button>} />
          <div className="px-4 py-3 text-[13px] leading-relaxed text-ink-2">Gönderim adresleri: <code className="font-mono">POST /v1/ingest</code> (toplu) ve <code className="font-mono">wss://…/v1/ingest/stream?token=…</code> (yüksek frekans). Biçim: <code className="font-mono">{'{"ticks":[{"s":"SEMBOL","p":1.23,"t":1732680000000}]}'}</code></div>
        </Group>
      )}
      {!!tpl?.configFields?.length && (
        <Group title="Ayarlar">
          <div className="flex flex-col gap-4 p-4">{tpl.configFields.map((fd: any) => <Field key={fd.key} label={fd.label} hint={fd.help}><FieldInput f={fd} value={cfg[fd.key]} onChange={(val) => setCfg(fd.key, val)} /></Field>)}</div>
        </Group>
      )}
      {p.kind === 'generic' && (
        <Group title="Tarif (JSON)"><div className="p-4"><TextArea value={f.values.spec} onChange={(e) => f.set({ spec: e.target.value })} mono rows={14} /></div></Group>
      )}
      {p.kind !== 'push' && (
        <Group title="Hız ve limitler" footer="Sağlayıcının planındaki limitleri girin; aşılmaması için istekler sıraya alınır. Boş bırakılan alan şablon varsayılanını kullanır.">
          <SettingRow title="Yoklama aralığı" description={`Anlık fiyatların kaç saniyede bir çekileceği (akış desteklemeyenler için). Varsayılan ${defaults?.pollSeconds ?? '—'} sn`}><NumberInput value={cfg.pollSeconds ?? null} onChange={(x) => setCfg('pollSeconds', x)} suffix="sn" placeholder={String(defaults?.pollSeconds ?? '')} /></SettingRow>
          <SettingRow title="Saniyede en fazla istek"><NumberInput value={rate.perSecond ?? null} onChange={(x) => setCfg('rate', { ...rate, perSecond: x })} placeholder={String(defaults?.rate?.perSecond ?? '—')} /></SettingRow>
          <SettingRow title="Dakikada en fazla istek"><NumberInput value={rate.perMinute ?? null} onChange={(x) => setCfg('rate', { ...rate, perMinute: x })} placeholder={String(defaults?.rate?.perMinute ?? '—')} /></SettingRow>
          <SettingRow title="Günde en fazla istek" description="Kota dolunca ertesi güne kadar bu sağlayıcı kullanılmaz."><NumberInput value={rate.perDay ?? null} onChange={(x) => setCfg('rate', { ...rate, perDay: x })} placeholder={String(defaults?.rate?.perDay ?? '—')} /></SettingRow>
          <SettingRow title="Zaman aşımı"><NumberInput value={cfg.timeoutMs ?? null} onChange={(x) => setCfg('timeoutMs', x)} suffix="ms" placeholder="20000" /></SettingRow>
        </Group>
      )}
      <SecretReveal open={!!token} title="Yeni gönderim belirteci" secret={token} onClose={() => setToken(null)} />
    </div>
  );
}

function Symbols({ p }: { p: any }) {
  const qc = useQueryClient();
  const can = useCan();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const list = useQuery({ queryKey: ['provider-symbols', p.id], queryFn: () => get<any[]>(`/api/providers/${p.id}/symbols`), refetchInterval: 8000 });
  const [automap, setAutomap] = useState(params.get('automap') === '1');
  return (
    <div className="flex flex-col gap-6">
      <CatalogCard p={p} />
      {can('symbols.edit') && (
        <div className="flex flex-col gap-3 rounded-[var(--radius-group)] bg-accent-soft p-4 sm:flex-row sm:items-center">
          <Icon icon={I.flash} size={22} className="text-accent-text" />
          <div className="flex-1"><div className="text-[15px] font-semibold">Mevcut paritelerle otomatik eşleştir</div><div className="text-[13px] text-ink-2">Bu sağlayıcıda karşılığı olan pariteleriniz bulunup kaynak olarak eklenir; böylece kaynaklar birbirinin yedeği olur.</div></div>
          <Button onClick={() => setAutomap(true)}>Eşleştirmeleri göster</Button>
        </div>
      )}
      <Group title="Bu sağlayıcıdan beslenen pariteler">
        {list.isLoading ? <div className="p-4"><Skeleton className="h-10" /></div> : !list.data?.length ? <div className="px-4 py-8 text-center text-[14px] text-ink-2">Henüz eşleme yok.</div> :
          list.data.map((s) => {
            const st = SYMBOL_STATUS[s.status ?? 'waiting'] ?? SYMBOL_STATUS.waiting;
            return <Row key={s.id} to={`/pariteler/${s.id}?tab=sources`} leading={<Logo name={s.code} light={s.logo_light} dark={s.logo_dark} color={s.color} size={34} />} title={<span className="flex items-center gap-2">{s.code}{s.active && <Badge tone="good">Aktif kaynak</Badge>}{!s.enabled && <Badge tone="muted">Kapalı</Badge>}</span>} subtitle={<span className="font-mono">{s.provider_symbol}</span>} trailing={<Status tone={st.tone} label={st.label} />} />;
          })}
      </Group>
      <AutomapSheet open={automap} onClose={() => setAutomap(false)} p={p} onDone={() => { void qc.invalidateQueries({ queryKey: ['provider-symbols', p.id] }); void qc.invalidateQueries({ queryKey: ['provider', String(p.id)] }); }} />
    </div>
  );
}

/** Sağlayıcının sembol listesi (katalog): son eşitleme, toplam sembol, "Şimdi eşitle" ve listeden parite ekleme. */
function CatalogCard({ p }: { p: any }) {
  const can = useCan();
  const qc = useQueryClient();
  const st = useQuery({
    queryKey: ['catalog-status'], queryFn: () => get<any[]>('/api/catalog/status'),
    refetchInterval: (qq) => ((qq.state.data ?? []).some((x: any) => x.id === p.id && (x.status === 'running' || x.status === 'pending')) ? 3000 : 30_000),
  });
  const row = st.data?.find((x: any) => x.id === p.id);
  const sync = useMutation({
    mutationFn: () => post(`/api/providers/${p.id}/catalog-sync`),
    onSuccess: () => { toast.success('Eşitleme başlatıldı'); void qc.invalidateQueries({ queryKey: ['catalog-status'] }); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  if (!row) return null;
  const busy = row.status === 'running' || row.status === 'pending';
  const subtitle = !p.enabled ? 'Sağlayıcı kapalı; açınca listesi otomatik çekilir.'
    : busy ? 'Liste çekiliyor…'
    : row.status === 'error' ? `Eşitlenemedi: ${row.error ?? 'bilinmeyen hata'}`
    : row.status === 'ok' ? `${ago(row.synced_at)} eşitlendi${row.attached ? ` · ${fmtNum(row.attached)} pariteye kaynak olarak bağlandı` : ''}`
    : !row.hasList ? (row.searchable ? 'Tam listesi yok: parite eklerken bu sağlayıcıda canlı arama yapılır, kaynaklar sembol kuralıyla bağlanır.' : 'Tam listesi yok: kaynaklar sembol kuralıyla bağlanır.')
    : 'Henüz eşitlenmedi.';
  return (
    <Group title="Sembol listesi" footer="Liste her gün yenilenir. Yeni pariteler eklendiğinde bu sağlayıcı, karşılığı varsa otomatik olarak kaynak olarak bağlanır.">
      <Row leading={<span className="flex h-9 w-9 items-center justify-center rounded-full bg-accent-soft text-accent-text"><Icon icon={busy ? I.loading : I.sync} size={19} className={busy ? 'animate-spin' : undefined} /></span>}
        title={row.hasList || row.total ? `${fmtNum(row.total ?? 0)} sembol` : 'Arama ile çalışır'} subtitle={<span className={row.status === 'error' ? 'text-down' : undefined}>{subtitle}</span>}
        trailing={can('providers.edit') && p.enabled && <Button size="sm" variant="secondary" icon={I.refresh} loading={sync.isPending} disabled={busy} onClick={() => sync.mutate()}>Şimdi eşitle</Button>} />
      {can('symbols.edit') && (row.total > 0 || row.searchable) && <Row to={`/pariteler?ekle=1&kaynak=${p.id}`} title="Bu sağlayıcıdan parite ekle" subtitle="Listesinde arayıp tek tıkla ekleyin; diğer kaynaklar da otomatik bağlanır." />}
    </Group>
  );
}

function AutomapSheet({ open, onClose, p, onDone }: { open: boolean; onClose: () => void; p: any; onDone: () => void }) {
  const q = useQuery({ queryKey: ['automap', p.id, open], queryFn: () => post(`/api/providers/${p.id}/automap`, { apply: false }), enabled: open });
  const [sel, setSel] = useState<Set<number>>(new Set());
  useEffect(() => { if (q.data) setSel(new Set(q.data.proposals.map((x: any) => x.symbolId))); }, [q.data]);
  const apply = useMutation({
    mutationFn: () => post(`/api/providers/${p.id}/automap`, { apply: true, symbolIds: [...sel] }),
    onSuccess: (r: any) => { toast.success(`${r.applied} parite eşlendi`); onDone(); onClose(); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const props: any[] = q.data?.proposals ?? [];
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title="Otomatik eşleştirme" description={`${p.name} biçimine göre önerilen semboller. Eklemeden önce kontrol edin; gerekirse parite sayfasından düzeltebilirsiniz.`} size="md"
      footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button disabled={!sel.size} loading={apply.isPending} onClick={() => apply.mutate()}>{sel.size} eşlemeyi ekle</Button></>}>
      {q.isLoading ? <Skeleton className="h-40" /> : !props.length ? <div className="rounded-2xl bg-surface-2 px-4 py-8 text-center text-[14px] text-ink-2">Eşlenecek yeni parite bulunamadı. Tüm uygun pariteler zaten bağlı olabilir.</div> : (
        <div className="overflow-hidden rounded-2xl bg-surface-2 divide-y divide-line">
          {props.map((x) => {
            const on = sel.has(x.symbolId);
            return (
              <button key={x.symbolId} type="button" onClick={() => { const n = new Set(sel); if (on) n.delete(x.symbolId); else n.add(x.symbolId); setSel(n); }} className="flex w-full items-center gap-3 px-4 py-2.5 text-left">
                <span className={cn('flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2', on ? 'border-accent bg-accent text-white' : 'border-line-strong')}>{on && <Icon icon={I.check} size={12} stroke={3} />}</span>
                <div className="min-w-0 flex-1"><div className="text-[14.5px] font-semibold">{x.code}</div><div className="truncate text-[12.5px] text-ink-2">{x.name}</div></div>
                <span className="font-mono text-[13px]">{x.providerSymbol}</span>
              </button>
            );
          })}
        </div>
      )}
    </Sheet>
  );
}

function TestTab({ p }: { p: any }) {
  const [symbol, setSymbol] = useState(p.template?.symbolHint ?? '');
  const run = useMutation({ mutationFn: () => post(`/api/providers/${p.id}/test`, { symbol }), onError: (e: ApiError) => toast.error(e.message) });
  return (
    <div className="flex flex-col gap-5">
      <Group title="Canlı bağlantı testi" footer="Kayıtlı bilgilerle anlık fiyat, geçmiş mum ve (destekliyorsa) canlı akış denenir. Çalışan motoru etkilemez.">
        <div className="flex flex-col gap-3 p-4">
          <div className="flex gap-2"><TextInput value={symbol} onChange={(e) => setSymbol(e.target.value)} mono className="flex-1" placeholder={p.template?.symbolHint} /><Button icon={I.play} loading={run.isPending} disabled={!symbol} onClick={() => run.mutate()}>Test et</Button></div>
          {p.template?.symbolHelp && <p className="px-1 text-[12.5px] text-ink-3">{p.template.symbolHelp}</p>}
        </div>
      </Group>
      {run.data && <TestResult r={run.data} />}
    </div>
  );
}
