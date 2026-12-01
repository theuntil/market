import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { get, post, put, ApiError } from '../lib/api';
import { useCan } from '../lib/session';
import { ago, fmtNum } from '../lib/format';
import { Badge, Button, Empty, ErrorState, Field, Group, Logo, NumberInput, PageHeader, PROVIDER_STATE, Segmented, Select, SecretInput, SkeletonList, Status, Switch, TextArea, TextInput, cn } from '../ui/core';
import { Icon, I } from '../ui/icons';
import { Sheet, SecretReveal } from '../ui/sheet';
import { SortableList } from '../ui/sortable';

export const CATEGORY_LABEL: Record<string, string> = { crypto: 'Kripto', forex: 'Döviz', stock: 'Hisse', bist: 'BIST', index: 'Endeks', metal: 'Metal', commodity: 'Emtia', etf: 'ETF', futures: 'Vadeli', macro: 'Makro', bond: 'Faiz', custom: 'Özel' };
export const PRICING_LABEL: Record<string, string> = { free: 'Ücretsiz', freemium: 'Ücretsiz plan var', paid: 'Ücretli' };

export function providerTone(p: any): { tone: any; label: string } {
  if (!p.enabled) return { tone: 'muted', label: 'Kapalı' };
  const st = p.status;
  if (!st) return { tone: 'warn', label: 'Bekleniyor' };
  if (st.state === 'running' && st.health < 50) return { tone: 'warn', label: 'Sorunlu' };
  if (st.state === 'running' && (st.stream ?? 0) + (st.poll ?? 0) === 0 && p.kind !== 'push') return { tone: 'neutral', label: 'Yedekte bekliyor' };
  return PROVIDER_STATE[st.state] ?? { tone: 'neutral', label: st.state };
}

export default function Providers() {
  const can = useCan();
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['providers'], queryFn: () => get<any[]>('/api/providers'), refetchInterval: 5000 });
  const [order, setOrder] = useState<any[] | null>(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (q.data && !order) setOrder(q.data); }, [q.data, order]);
  const list = order ? order.map((o) => q.data?.find((p) => p.id === o.id) ?? o) : q.data ?? [];
  const changed = order && q.data && order.map((p) => p.id).join() !== [...q.data].sort((a, b) => a.priority - b.priority).map((p) => p.id).join();
  const save = useMutation({
    mutationFn: () => put('/api/providers-order', { ids: order!.map((p) => p.id) }),
    onSuccess: async () => { toast.success('Öncelik sırası kaydedildi'); await qc.invalidateQueries({ queryKey: ['providers'] }); setOrder(null); },
    onError: (e: ApiError) => toast.error(e.message),
  });

  return (
    <>
      <PageHeader title="Sağlayıcılar" subtitle="Üstteki sağlayıcı önceliklidir. Bir paritede veri yoksa sıradaki sağlayıcı devreye girer."
        actions={can('providers.edit') && <Button icon={I.add} onClick={() => setAdding(true)}>Sağlayıcı ekle</Button>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <SkeletonList rows={6} /> : !list.length ? (
        <Empty icon={I.plug} title="Henüz sağlayıcı yok" text="Hazır şablonlardan birini seçip API anahtarınızı girin; veri hemen akmaya başlar." action={can('providers.edit') && <Button icon={I.add} onClick={() => setAdding(true)}>Sağlayıcı ekle</Button>} />
      ) : (
        <Group footer={can('providers.edit') ? 'Sırayı değiştirmek için tutup sürükleyin. Pariteye özel sıralama, parite sayfasındaki Kaynaklar sekmesinden yapılır.' : undefined}>
          <SortableList items={list} getId={(p) => p.id} disabled={!can('providers.edit')} onChange={setOrder} render={(p, i, handle) => {
            const t = providerTone(p);
            const st = p.status;
            return (
              <div className={cn('flex items-center gap-2 pl-2 pr-3 py-2.5', i > 0 && 'border-t border-line')}>
                {handle}
                <button type="button" onClick={() => nav(`/saglayicilar/${p.id}`)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                  <Logo name={p.name} light={p.logo_light} dark={p.logo_dark} color={p.template?.color} size={42} rounded="xl" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2"><span className="truncate text-[15px] font-bold">{p.name}</span>{p.mode === 'fallback' && <Badge tone="neutral">Yedek</Badge>}</div>
                    <div className="truncate text-[13px] text-ink-2">
                      {fmtNum(p.symbols)} parite
                      {st?.stream ? ` · ${st.stream} akışta` : ''}{st?.poll ? ` · ${st.poll} yoklamada` : ''}
                      {st?.lastError && t.tone !== 'good' ? ` · ${st.lastError}` : ''}
                    </div>
                  </div>
                  <div className="hidden w-40 sm:block"><Status tone={t.tone} label={t.label} pulse={t.tone === 'good'} /></div>
                  <div className="hidden w-20 text-right md:block">{st && p.enabled && <span className={cn('tabular text-[13px] font-semibold', st.health >= 80 ? 'text-up' : st.health >= 50 ? 'text-warn' : 'text-down')}>%{st.health}</span>}</div>
                  <Icon icon={I.right} size={18} className="text-ink-3" />
                </button>
              </div>
            );
          }} />
        </Group>
      )}
      {changed && (
        <div className="fixed inset-x-0 bottom-[calc(76px+env(safe-area-inset-bottom))] lg:bottom-6 z-50 flex justify-center px-3">
          <div className="flex w-full max-w-[520px] items-center gap-3 rounded-full bg-ink py-2 pl-5 pr-2 text-bg shadow-[0_12px_40px_rgba(0,0,0,0.28)]">
            <span className="flex-1 text-[14px] font-semibold">Öncelik sırası değişti</span>
            <button type="button" className="h-9 rounded-full px-4 text-[14px] font-semibold opacity-80 hover:opacity-100" onClick={() => setOrder(null)}>Vazgeç</button>
            <Button loading={save.isPending} onClick={() => save.mutate()} className="!bg-accent">Kaydet</Button>
          </div>
        </div>
      )}
      <AddProviderSheet open={adding} onClose={() => setAdding(false)} />
    </>
  );
}

// ---- Sağlayıcı ekleme sihirbazı --------------------------------------------------------
export function AddProviderSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const catalog = useQuery({ queryKey: ['provider-catalog'], queryFn: () => get<any[]>('/api/providers/catalog'), staleTime: Infinity, enabled: open });
  const [cat, setCat] = useState('all');
  const [q, setQ] = useState('');
  const [tpl, setTpl] = useState<any>(null);
  useEffect(() => { if (open) { setTpl(null); setQ(''); setCat('all'); } }, [open]);
  const items = useMemo(() => (catalog.data ?? []).filter((t) => (cat === 'all' || t.categories.includes(cat)) && (!q || `${t.name} ${t.description}`.toLocaleLowerCase('tr-TR').includes(q.toLocaleLowerCase('tr-TR')))), [catalog.data, cat, q]);
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title={tpl ? tpl.name : 'Sağlayıcı ekle'} description={tpl ? tpl.description : 'Hazır şablonlardan birini seçin. Bilgilerinizi girdiğinizde sağlayıcı kullanıma hazır olur.'} size="lg" dismissable={!tpl}>
      {tpl ? <ConfigureProvider tpl={tpl} onBack={() => setTpl(null)} onDone={onClose} /> : (
        <div className="flex flex-col gap-4">
          <TextInput leading={I.search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Sağlayıcı ara" />
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
            {['all', 'crypto', 'forex', 'bist', 'stock', 'metal', 'index', 'macro', 'custom'].map((c) => (
              <button key={c} type="button" onClick={() => setCat(c)} className={cn('h-8 shrink-0 rounded-full px-3.5 text-[13px] font-semibold', cat === c ? 'bg-ink text-bg' : 'bg-surface-2 text-ink-2')}>{c === 'all' ? 'Tümü' : CATEGORY_LABEL[c]}</button>
            ))}
          </div>
          {catalog.isLoading ? <SkeletonList rows={4} /> : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {items.map((t) => (
                <button key={t.kind} type="button" onClick={() => setTpl(t)} className="flex items-start gap-3 rounded-2xl bg-surface-2 p-3.5 text-left transition-colors hover:bg-surface-3">
                  <Logo name={t.name} color={t.color} size={40} rounded="xl" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5"><span className="text-[14.5px] font-bold">{t.name}</span>{t.keyless && <Badge tone="good">Anahtarsız</Badge>}</div>
                    <div className="mt-0.5 line-clamp-2 text-[12.5px] leading-snug text-ink-2">{t.description}</div>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      <Badge tone={t.pricing === 'paid' ? 'warn' : 'neutral'}>{PRICING_LABEL[t.pricing]}</Badge>
                      {t.capabilities.stream && <Badge tone="info">Canlı akış</Badge>}
                      {!t.verified && <Badge tone="muted">Test ile doğrulayın</Badge>}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}

export function FieldInput({ f, value, onChange, hint, set }: { f: any; value: any; onChange: (v: any) => void; hint?: string; set?: boolean }) {
  if (f.type === 'secret') return <SecretInput value={value ?? ''} onChange={onChange} set={set} hint={hint} placeholder={f.placeholder} />;
  if (f.type === 'boolean') return <Switch checked={value ?? !!f.default} onChange={onChange} label={f.label} />;
  if (f.type === 'number') return <NumberInput value={value ?? (f.default as number) ?? null} onChange={onChange} />;
  if (f.type === 'select') return <Select value={value ?? f.default ?? ''} onChange={onChange} options={f.options ?? []} />;
  if (f.type === 'textarea') return <TextArea value={value ?? ''} onChange={(e) => onChange(e.target.value)} mono placeholder={f.placeholder} />;
  return <TextInput value={value ?? (f.default as string) ?? ''} onChange={(e) => onChange(e.target.value)} placeholder={f.placeholder} mono={f.type === 'url'} />;
}

function ConfigureProvider({ tpl, onBack, onDone }: { tpl: any; onBack: () => void; onDone: () => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const can = useCan();
  const [name, setName] = useState(tpl.name);
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [cfg, setCfg] = useState<Record<string, any>>({});
  const [mode, setMode] = useState<'always' | 'fallback'>(tpl.defaults.mode);
  const [spec, setSpec] = useState('');
  const [symbol, setSymbol] = useState(tpl.symbolHint);
  const [test, setTest] = useState<any>(null);
  const [token, setToken] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<number | null>(null);
  const parsedSpec = useMemo(() => { if (tpl.kind !== 'generic' || !spec.trim()) return undefined; try { return JSON.parse(spec); } catch { return null; } }, [spec, tpl.kind]);

  const runTest = useMutation({
    mutationFn: () => post('/api/providers/test-draft', { kind: tpl.kind, config: cfg, credentials: creds, spec: parsedSpec, symbol }),
    onSuccess: setTest, onError: (e: ApiError) => toast.error(e.message),
  });
  const create = useMutation({
    mutationFn: () => post('/api/providers', { kind: tpl.kind, name, mode, config: cfg, credentials: creds, spec: parsedSpec }),
    onSuccess: async (r: any) => {
      await qc.invalidateQueries({ queryKey: ['providers'] });
      toast.success(`${name} eklendi${r.enabled ? ' ve çalışıyor' : ''}`);
      if (r.generatedToken) { setToken(r.generatedToken); setCreatedId(r.id); return; }
      onDone();
      nav(`/saglayicilar/${r.id}?tab=symbols&automap=1`);
    },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const missing = tpl.credentialFields.filter((f: any) => f.required && !creds[f.key] && tpl.kind !== 'push');
  const topRef = useRef<HTMLDivElement>(null);
  useEffect(() => { topRef.current?.scrollIntoView({ block: 'start' }); }, []);

  return (
    <div className="flex flex-col gap-5">
      <div ref={topRef} className="-mb-5 h-0" />
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1 self-start text-[14px] font-semibold text-accent-text"><Icon icon={I.left} size={16} />Tüm şablonlar</button>
      {tpl.docsUrl && <a href={tpl.docsUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 self-start text-[13.5px] font-semibold text-accent-text">Sağlayıcı dokümantasyonu <Icon icon={I.external} size={14} /></a>}
      <Field label="Görünen ad"><TextInput value={name} onChange={(e) => setName(e.target.value)} /></Field>
      {!!tpl.credentialFields.length && tpl.kind !== 'push' && (
        <Group title="Bağlantı bilgileri" footer="Bilgiler şifrelenerek saklanır ve panelde bir daha gösterilmez.">
          <div className="flex flex-col gap-4 p-4">
            {!can('providers.secrets') && <div className="text-[13px] text-warn">Anahtar girmek için "API anahtarlarını değiştir" yetkisi gerekir.</div>}
            {tpl.credentialFields.map((f: any) => <Field key={f.key} label={f.label} hint={f.help} optional={!f.required}><FieldInput f={f} value={creds[f.key]} onChange={(v) => setCreds({ ...creds, [f.key]: v })} /></Field>)}
          </div>
        </Group>
      )}
      {tpl.kind === 'push' && <div className="rounded-2xl bg-accent-soft p-4 text-[14px] leading-relaxed">Oluşturunca gizli bir gönderim belirteci üretilir. Botunuz fiyatları <code className="font-mono">POST /v1/ingest</code> adresine <code className="font-mono">Authorization: Bearer &lt;belirteç&gt;</code> ile gönderir.</div>}
      {tpl.kind === 'generic' && (
        <Field label="Tarif (JSON)" hint="Adres şablonları ve alan eşlemesi. Ayrıntılar: docs/SAGLAYICILAR.md" error={parsedSpec === null ? 'Geçerli JSON değil' : undefined}>
          <TextArea value={spec} onChange={(e) => setSpec(e.target.value)} mono rows={10} placeholder={'{\n  "baseUrl": "https://api.ornek.com",\n  "headers": { "Authorization": "Bearer {cred.apiKey}" },\n  "quotes": { "path": "/quote?symbols={symbols}", "batch": 50, "list": "data",\n    "map": { "symbol": "s", "price": "p", "time": "t", "timeUnit": "ms" } }\n}'} />
        </Field>
      )}
      {!!tpl.configFields.length && (
        <Group title="Ayarlar">
          <div className="flex flex-col gap-4 p-4">{tpl.configFields.map((f: any) => <Field key={f.key} label={f.label} hint={f.help}><FieldInput f={f} value={cfg[f.key]} onChange={(v) => setCfg({ ...cfg, [f.key]: v })} /></Field>)}</div>
        </Group>
      )}
      <Field label="Çalışma şekli" hint={mode === 'always' ? 'Eşlenen tüm pariteler için sürekli veri alır (anında yedek geçişi).' : 'Yalnızca üstteki kaynaklar veri veremezse devreye girer; kota/limit tasarrufu sağlar.'}>
        <Segmented value={mode} onChange={setMode} options={[{ value: 'always', label: 'Sürekli çalış' }, { value: 'fallback', label: 'Sadece yedek' }]} />
      </Field>
      {tpl.kind !== 'push' && (
        <Group title="Bağlantı testi">
          <div className="flex flex-col gap-3 p-4">
            <div className="flex gap-2"><TextInput value={symbol} onChange={(e) => setSymbol(e.target.value)} mono className="flex-1" placeholder={tpl.symbolHint} /><Button variant="secondary" icon={I.play} loading={runTest.isPending} onClick={() => runTest.mutate()}>Test et</Button></div>
            {tpl.symbolHelp && <p className="px-1 text-[12.5px] text-ink-3">{tpl.symbolHelp}</p>}
            {test && <TestResult r={test} />}
          </div>
        </Group>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onBack}>Geri</Button>
        <Button loading={create.isPending} disabled={!name || (tpl.kind === 'generic' && !parsedSpec)} onClick={() => create.mutate()}>{missing.length ? 'Kapalı olarak ekle' : 'Ekle ve başlat'}</Button>
      </div>
      <SecretReveal open={!!token} title="Gönderim belirteci" secret={token} onClose={() => { setToken(null); onDone(); if (createdId) nav(`/saglayicilar/${createdId}`); }}
        note={<>Botunuzdan örnek gönderim:<pre className="mt-2 overflow-x-auto rounded-xl bg-surface-2 p-3 font-mono text-[12px]">{`curl -X POST https://API_ADRESINIZ/v1/ingest \\\n  -H "Authorization: Bearer ${token ?? ''}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"ticks":[{"s":"SEMBOL","p":123.45}]}'`}</pre></>} />
    </div>
  );
}

export function TestResult({ r }: { r: any }) {
  return (
    <div className="flex flex-col gap-2">
      {r.steps.map((s: any, i: number) => (
        <div key={i} className={cn('flex gap-3 rounded-2xl p-3.5', s.ok ? 'bg-up-soft' : 'bg-down-soft')}>
          <Icon icon={s.ok ? I.checkCircle : I.alert} size={20} className={cn('shrink-0 mt-px', s.ok ? 'text-up' : 'text-down')} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2 text-[14px] font-semibold"><span>{s.name}</span><span className="tabular text-[12px] font-medium text-ink-3">{fmtNum(s.ms)} ms</span></div>
            <div className="mt-0.5 break-words text-[13px] text-ink-2">{s.message}</div>
            {s.sample && <details className="mt-1.5"><summary className="cursor-pointer text-[12.5px] font-semibold text-accent-text">Ham yanıtı göster</summary><pre className="mt-1.5 max-h-48 overflow-auto rounded-lg bg-surface p-2 font-mono text-[11.5px]">{JSON.stringify(s.sample, null, 2)}</pre></details>}
          </div>
        </div>
      ))}
      {!!r.logs?.length && <details><summary className="cursor-pointer px-1 text-[12.5px] font-semibold text-ink-2">Adaptör kayıtları ({r.logs.length})</summary><pre className="mt-1.5 max-h-40 overflow-auto rounded-lg bg-surface-2 p-2 font-mono text-[11.5px]">{r.logs.join('\n')}</pre></details>}
    </div>
  );
}

export { ago };
