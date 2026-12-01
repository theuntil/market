import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { del, get, patch, post, ApiError } from '../lib/api';
import { useCan } from '../lib/session';
import { ago, fmtDateTime, fmtNum, safeHref } from '../lib/format';
import { Badge, Button, Empty, ErrorState, Field, Group, Logo, Menu, NumberInput, PageHeader, Segmented, Select, SettingRow, SkeletonList, Status, Switch, TextInput, cn } from '../ui/core';
import { Icon, I } from '../ui/icons';
import { Sheet, SecretReveal, useConfirm } from '../ui/sheet';
import { LogoPair } from '../ui/media';
import { FieldInput } from './providers';

export default function News() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'items';
  const can = useCan();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <PageHeader title="Haberler" subtitle="Haber kaynaklarından gelen haberler paritelerle otomatik eşleştirilir ve API'de /v1/news altında sunulur."
        actions={can('news.edit') && <Button icon={I.add} onClick={() => setAdding(true)}>Kaynak ekle</Button>} />
      <div className="mb-6"><Segmented tabs value={tab} onChange={(v) => setParams({ tab: v }, { replace: true })} options={[{ value: 'items', label: 'Son haberler' }, { value: 'sources', label: 'Kaynaklar' }]} /></div>
      {tab === 'items' ? <Items /> : <Sources onAdd={() => setAdding(true)} />}
      <SourceSheet open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

function Items() {
  const can = useCan();
  const qc = useQueryClient();
  const sources = useQuery({ queryKey: ['news-sources'], queryFn: () => get<any[]>('/api/news/sources') });
  const [q, setQ] = useState('');
  const [deb, setDeb] = useState('');
  const [source, setSource] = useState('');
  useEffect(() => { const t = setTimeout(() => setDeb(q), 350); return () => clearTimeout(t); }, [q]);
  const list = useInfiniteQuery({
    queryKey: ['news-items', deb, source],
    queryFn: ({ pageParam }) => get<any[]>('/api/news/items', { q: deb || undefined, source: source || undefined, before: pageParam, limit: 40 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.length === 40 ? last[last.length - 1].published_at : undefined),
    refetchInterval: 60_000,
  });
  const hide = useMutation({ mutationFn: (x: { id: number; hidden: boolean }) => patch(`/api/news/items/${x.id}`, { hidden: x.hidden }), onSuccess: (_, x) => { toast.success(x.hidden ? 'Haber gizlendi' : 'Haber yeniden yayında'); void qc.invalidateQueries({ queryKey: ['news-items'] }); } });
  const rows = list.data?.pages.flat() ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 sm:flex-row">
        <TextInput leading={I.search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Başlıkta ara" className="sm:flex-1" />
        <Select value={source} onChange={setSource} className="sm:w-56" options={[{ value: '', label: 'Tüm kaynaklar' }, ...(sources.data ?? []).map((s) => ({ value: String(s.id), label: s.name }))]} />
      </div>
      {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : list.isLoading ? <SkeletonList rows={6} /> : !rows.length ? (
        <Empty icon={I.news} title="Henüz haber yok" text="Bir haber kaynağı ekleyin; ilk haberler birkaç dakika içinde gelir." />
      ) : (
        <div className="overflow-hidden rounded-[var(--radius-group)] bg-surface divide-y divide-line">
          {rows.map((n) => (
            <div key={n.id} className={cn('flex gap-3 px-4 py-3.5', n.hidden && 'opacity-50')}>
              {safeHref(n.image_url) ? <img src={safeHref(n.image_url)} alt="" loading="lazy" className="h-16 w-16 shrink-0 rounded-xl bg-surface-2 object-cover sm:h-[72px] sm:w-[104px]" onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} /> : null}
              <div className="min-w-0 flex-1">
                <a href={safeHref(n.url)} target="_blank" rel="noreferrer noopener" className="line-clamp-2 text-[15px] font-semibold leading-snug hover:text-accent-text">{n.title}</a>
                {n.summary && <p className="mt-1 line-clamp-2 text-[13px] leading-snug text-ink-2">{n.summary}</p>}
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-3">
                  <span className="font-semibold text-ink-2">{n.source_name}</span><span>{ago(n.published_at)}</span>
                  {n.symbolCodes.slice(0, 6).map((c: string) => <Badge key={c} tone="info">{c}</Badge>)}
                  {n.hidden && <Badge tone="muted">Gizli</Badge>}
                </div>
              </div>
              {can('news.edit') && <Menu items={[{ label: n.hidden ? 'Yeniden yayınla' : 'API\'de gizle', icon: n.hidden ? I.eye : I.eyeOff, onSelect: () => hide.mutate({ id: n.id, hidden: !n.hidden }) }]} />}
            </div>
          ))}
        </div>
      )}
      {list.hasNextPage && <div className="flex justify-center"><Button variant="secondary" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Daha eski haberler</Button></div>}
    </div>
  );
}

function Sources({ onAdd }: { onAdd: () => void }) {
  const can = useCan();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const q = useQuery({ queryKey: ['news-sources'], queryFn: () => get<any[]>('/api/news/sources'), refetchInterval: 20_000 });
  const catalog = useQuery({ queryKey: ['news-catalog'], queryFn: () => get<any[]>('/api/news/catalog'), staleTime: Infinity });
  const [edit, setEdit] = useState<any>(null);
  const toggle = useMutation({ mutationFn: (x: { id: number; enabled: boolean }) => patch(`/api/news/sources/${x.id}`, { enabled: x.enabled }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['news-sources'] }), onError: (e: ApiError) => toast.error(e.message) });
  const run = useMutation({ mutationFn: (id: number) => post(`/api/news/sources/${id}/run`), onSuccess: () => toast.success('Kaynak şimdi taranıyor'), onError: (e: ApiError) => toast.error(e.message) });
  const remove = useMutation({ mutationFn: (id: number) => del(`/api/news/sources/${id}`), onSuccess: () => { toast.success('Kaynak silindi'); void qc.invalidateQueries({ queryKey: ['news-sources'] }); }, onError: (e: ApiError) => toast.error(e.message) });
  if (q.isLoading) return <SkeletonList rows={4} />;
  if (!q.data?.length) return <Empty icon={I.rss} title="Haber kaynağı yok" text="RSS akışı, Yahoo, GDELT veya kendi haber API'nizi ekleyin." action={can('news.edit') && <Button icon={I.add} onClick={onAdd}>Kaynak ekle</Button>} />;
  return (
    <>
      <Group footer="Haber başlığında paritenin kodu, adı veya anahtar kelimeleri geçerse haber o pariteye bağlanır. Anahtar kelimeleri parite sayfasından ekleyebilirsiniz.">
        {q.data.map((s) => {
          const tpl = catalog.data?.find((t) => t.kind === s.kind);
          const ok = s.last_ok_at && (!s.last_error || new Date(s.last_ok_at) > new Date(s.last_run_at ?? 0));
          return (
            <div key={s.id} className="flex items-center gap-3 px-4 py-3">
              <Logo name={s.name} light={s.logo_light} dark={s.logo_dark} size={40} rounded="xl" />
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => can('news.edit') && setEdit(s)}>
                <div className="flex flex-wrap items-center gap-2"><span className="text-[15px] font-semibold">{s.name}</span><span className="text-[12.5px] text-ink-3">{tpl?.name ?? s.kind}</span></div>
                <div className="truncate text-[12.5px] text-ink-2">
                  {fmtNum(s.items24)} haber (24 sa) · toplam {fmtNum(s.items)}{s.kind !== 'push' && ` · ${Math.round(s.poll_seconds / 60)} dk'da bir`}
                  {s.last_run_at && ` · son tarama ${ago(s.last_run_at)}`}
                </div>
                {s.last_error && !ok && <div className="mt-0.5 truncate text-[12.5px] text-down">{s.last_error}</div>}
              </button>
              <div className="hidden sm:block"><Status tone={!s.enabled ? 'muted' : s.last_error && !ok ? 'bad' : s.last_ok_at ? 'good' : 'warn'} label={!s.enabled ? 'Kapalı' : s.last_error && !ok ? 'Hata' : s.last_ok_at ? 'Çalışıyor' : 'Bekleniyor'} /></div>
              {can('news.edit') && <>
                <Switch checked={s.enabled} onChange={(v) => toggle.mutate({ id: s.id, enabled: v })} label="Kaynak açık" />
                <Menu items={[
                  { label: 'Düzenle', icon: I.edit, onSelect: () => setEdit(s) },
                  ...(s.kind !== 'push' ? [{ label: 'Şimdi tara', icon: I.refresh, onSelect: () => run.mutate(s.id) }] : []),
                  'sep',
                  { label: 'Sil', icon: I.trash, danger: true, onSelect: async () => { if (await confirm({ title: `${s.name} silinsin mi?`, message: 'Bu kaynaktan gelen tüm haberler de silinir.', confirmText: 'Sil', danger: true })) remove.mutate(s.id); } },
                ]} />
              </>}
            </div>
          );
        })}
      </Group>
      {edit && <SourceSheet open source={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function SourceSheet({ open, onClose, source }: { open: boolean; onClose: () => void; source?: any }) {
  const qc = useQueryClient();
  const catalog = useQuery({ queryKey: ['news-catalog'], queryFn: () => get<any[]>('/api/news/catalog'), staleTime: Infinity, enabled: open });
  const [tpl, setTpl] = useState<any>(null);
  const [name, setName] = useState('');
  const [cfg, setCfg] = useState<Record<string, any>>({});
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [poll, setPoll] = useState<number | null>(10);
  const [logo, setLogo] = useState<{ light: string | null; dark: string | null }>({ light: null, dark: null });
  const [test, setTest] = useState<any>(null);
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setTest(null);
    if (source) { setName(source.name); setCfg(source.config ?? {}); setCreds({}); setPoll(Math.round(source.poll_seconds / 60)); setLogo({ light: source.logo_light, dark: source.logo_dark }); }
    else { setTpl(null); setName(''); setCfg({}); setCreds({}); setLogo({ light: null, dark: null }); }
  }, [open, source]);
  useEffect(() => { if (source && catalog.data) setTpl(catalog.data.find((t) => t.kind === source.kind)); }, [source, catalog.data]);
  const pick = (t: any) => { setTpl(t); setName(t.name); setCfg(Object.fromEntries(t.configFields.filter((f: any) => f.default != null).map((f: any) => [f.key, f.default]))); setPoll(Math.max(1, Math.round((t.defaultPollSeconds || 600) / 60))); };
  const runTest = useMutation({ mutationFn: () => post('/api/news/test', { kind: tpl.kind, config: cfg, credentials: creds, id: source?.id }), onSuccess: setTest, onError: (e: ApiError) => toast.error(e.message) });
  const save = useMutation({
    mutationFn: () => {
      const body = { name, config: cfg, poll_seconds: Math.max(60, (poll ?? 10) * 60), logo_light: logo.light ?? '', logo_dark: logo.dark ?? '' };
      if (source) return patch(`/api/news/sources/${source.id}`, { ...body, credentials: Object.fromEntries(Object.entries(creds).filter(([, v]) => v)) });
      return post('/api/news/sources', { ...body, kind: tpl.kind, credentials: creds, enabled: true });
    },
    onSuccess: (r: any) => {
      void qc.invalidateQueries({ queryKey: ['news-sources'] });
      toast.success(source ? 'Kaynak güncellendi' : `${name} eklendi`);
      if (r?.generatedToken) { setToken(r.generatedToken); return; }
      onClose();
    },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const missingRequired = tpl && (tpl.configFields.some((f: any) => f.required && !cfg[f.key]) || (!source && tpl.kind !== 'push' && tpl.credentialFields.some((f: any) => f.required && !creds[f.key])));
  return (
    <>
      <Sheet open={open && !token} onOpenChange={(v) => !v && onClose()} title={source ? source.name : tpl ? tpl.name : 'Haber kaynağı ekle'} description={tpl?.description} size="md"
        footer={tpl && <><Button variant="secondary" onClick={() => (source ? onClose() : setTpl(null))}>{source ? 'Vazgeç' : 'Geri'}</Button><Button loading={save.isPending} disabled={!name || missingRequired} onClick={() => save.mutate()}>{source ? 'Kaydet' : 'Ekle'}</Button></>}>
        {!tpl ? (
          <div className="grid grid-cols-1 gap-2">
            {(catalog.data ?? []).map((t) => (
              <button key={t.kind} type="button" onClick={() => pick(t)} className="flex items-start gap-3 rounded-2xl bg-surface-2 p-3.5 text-left hover:bg-surface-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface text-ink-2"><Icon icon={t.kind === 'rss' ? I.rss : t.kind === 'push' ? I.send : t.kind === 'json' ? I.code : I.news} size={20} /></span>
                <div className="min-w-0 flex-1"><div className="flex items-center gap-2 text-[14.5px] font-bold">{t.name}{t.keyless && <Badge tone="good">Anahtarsız</Badge>}</div><div className="mt-0.5 text-[12.5px] leading-snug text-ink-2">{t.description}</div></div>
              </button>
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            <Field label="Ad"><TextInput value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <LogoPair name={name || tpl.name} light={logo.light} dark={logo.dark} onChange={(light, dark) => setLogo({ light, dark })} />
            {tpl.kind !== 'push' && tpl.credentialFields.map((f: any) => <Field key={f.key} label={f.label} hint={f.help} optional={!f.required}><FieldInput f={f} value={creds[f.key]} set={!!source?.credentials_hint?.[f.key]} hint={source?.credentials_hint?.[f.key]} onChange={(v) => setCreds({ ...creds, [f.key]: v })} /></Field>)}
            {tpl.configFields.map((f: any) => <Field key={f.key} label={f.label} hint={f.help} optional={!f.required}><FieldInput f={f} value={cfg[f.key]} onChange={(v) => setCfg({ ...cfg, [f.key]: v })} /></Field>)}
            {tpl.kind !== 'push' && <Field label="Tarama sıklığı"><NumberInput value={poll} onChange={setPoll} min={1} max={1440} suffix="dakika" /></Field>}
            {tpl.kind === 'push' && source && <div className="rounded-2xl bg-surface-2 p-4 text-[13.5px] leading-relaxed text-ink-2">Gönderim adresi: <code className="font-mono">POST /v1/ingest/news</code> · Belirteç: <span className="font-mono">{source.credentials_hint?.token ?? '—'}</span></div>}
            {tpl.kind !== 'push' && (
              <div className="flex flex-col gap-3">
                <Button variant="secondary" icon={I.play} loading={runTest.isPending} disabled={missingRequired} onClick={() => runTest.mutate()}>Kaynağı test et</Button>
                {test && (test.ok ? (
                  <div className="rounded-2xl bg-up-soft p-3.5">
                    <div className="text-[14px] font-semibold text-up">{test.count} haber okundu</div>
                    <ul className="mt-2 flex flex-col gap-1.5">{test.items.map((n: any, i: number) => <li key={i} className="text-[13px] leading-snug"><span className="text-ink-3">{fmtDateTime(n.publishedAt)}</span> · {n.title}</li>)}</ul>
                  </div>
                ) : <div className="rounded-2xl bg-down-soft p-3.5 text-[13.5px] text-down">{test.error}</div>)}
              </div>
            )}
          </div>
        )}
      </Sheet>
      <SecretReveal open={!!token} title="Haber gönderim belirteci" secret={token} onClose={() => { setToken(null); onClose(); }}
        note={<>Haber API'niz haberleri şöyle gönderir:<pre className="mt-2 overflow-x-auto rounded-xl bg-surface-2 p-3 font-mono text-[12px]">{`POST /v1/ingest/news\nAuthorization: Bearer ${token ?? ''}\n\n{"items":[{"id":"123","title":"…","url":"https://…","publishedAt":"2026-01-01T10:00:00Z","symbols":["USDTRY"]}]}`}</pre></>} />
    </>
  );
}

export { SettingRow };
