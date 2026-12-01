import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { del, get, patch, post, ApiError } from '../lib/api';
import { useCan, useSession } from '../lib/session';
import { ago, fmtCompact, fmtDate, fmtNum, safeHref } from '../lib/format';
import { Badge, Button, Card, ErrorState, Field, Group, Logo, Menu, NumberInput, PageHeader, Row, Segmented, SettingRow, Skeleton, Status, Switch, TagInput, TextArea, TextInput, cn } from '../ui/core';
import { Icon, I } from '../ui/icons';
import { Sheet, SecretReveal, useConfirm } from '../ui/sheet';
import { useForm } from '../ui/savebar';
import { LogoPair } from '../ui/media';
import { BarList, TimeChart } from '../ui/charts';
import { useAssetClasses } from './symbols';

export default function ProjectDetail() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'keys';
  const can = useCan();
  const nav = useNavigate();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const q = useQuery({ queryKey: ['project', id], queryFn: () => get(`/api/projects/${id}`) });
  const p = q.data;
  const remove = useMutation({ mutationFn: () => del(`/api/projects/${id}`), onSuccess: () => { toast.success('Proje silindi'); void qc.invalidateQueries({ queryKey: ['projects'] }); nav('/projeler'); }, onError: (e: ApiError) => toast.error(e.message) });
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!p) return <Skeleton className="h-64" />;
  return (
    <>
      <PageHeader back="/projeler" leading={<Logo name={p.name} light={p.logo_light} dark={p.logo_dark} color={p.color} size={56} rounded="xl" />} title={p.name}
        subtitle={<span className="flex items-center gap-3">{p.status === 'paused' ? <Badge tone="warn">Duraklatıldı</Badge> : <Status tone="good" label="Aktif" />}{safeHref(p.website) && <a href={safeHref(p.website)} target="_blank" rel="noreferrer noopener" className="text-accent-text">{p.website.replace(/^https?:\/\//, '')}</a>}</span>}
        actions={can('projects.edit') && <Menu items={[{ label: 'Projeyi sil', icon: I.trash, danger: true, onSelect: async () => { if (await confirm({ title: `${p.name} silinsin mi?`, message: 'Projenin tüm API anahtarları hemen geçersiz olur ve bu anahtarları kullanan siteler veri alamaz.', confirmText: 'Sil', danger: true, typeToConfirm: p.name })) remove.mutate(); } }]} />} />
      <div className="mb-6 overflow-x-auto"><Segmented tabs value={tab} onChange={(v) => setParams({ tab: v }, { replace: true })} options={[{ value: 'keys', label: 'API anahtarları' }, { value: 'usage', label: 'Kullanım' }, { value: 'settings', label: 'Ayarlar' }]} /></div>
      {tab === 'keys' && <Keys p={p} />}
      {tab === 'usage' && <Usage id={p.id} />}
      {tab === 'settings' && <ProjectSettings p={p} />}
    </>
  );
}

const SCOPE_LABEL: Record<string, string> = { symbols: 'Pariteler', quotes: 'Fiyatlar', candles: 'Mumlar', stream: 'Canlı akış', news: 'Haberler', convert: 'Çevirici', udf: 'TradingView UDF' };

function Keys({ p }: { p: any }) {
  const can = useCan();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [reveal, setReveal] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['project', p.id] });
  const revoke = useMutation({ mutationFn: (kid: string) => del(`/api/keys/${kid}`), onSuccess: () => { toast.success('Anahtar iptal edildi'); void refresh(); }, onError: (e: ApiError) => toast.error(e.message) });
  const rotate = useMutation({ mutationFn: (k: { id: string; grace: number }) => post(`/api/keys/${k.id}/rotate`, { graceHours: k.grace }), onSuccess: (r: any) => { setReveal(r.key); void refresh(); }, onError: (e: ApiError) => toast.error(e.message) });
  const active = p.keys.filter((k: any) => k.status === 'active');
  const revoked = p.keys.filter((k: any) => k.status !== 'active');
  return (
    <div className="flex flex-col gap-7">
      <Group title="Aktif anahtarlar" action={can('projects.keys') && <Button size="sm" variant="ghost" icon={I.add} onClick={() => setCreating(true)}>Anahtar oluştur</Button>}
        footer="Gizli anahtar (mk_live_) yalnızca sunucuda kullanılır. Tarayıcı ve mobil uygulama için izinli sitelere bağlı herkese açık anahtar (mk_pub_) kullanın.">
        {!active.length ? <div className="px-4 py-8 text-center text-[14px] text-ink-2">Aktif anahtar yok.</div> : active.map((k: any) => (
          <div key={k.id} className="flex items-center gap-3 px-4 py-3">
            <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-full', k.type === 'secret' ? 'bg-accent-soft text-accent-text' : 'bg-up-soft text-up')}><Icon icon={k.type === 'secret' ? I.lock : I.globe} size={19} /></span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2"><span className="text-[15px] font-semibold">{k.name}</span><Badge tone={k.type === 'secret' ? 'info' : 'good'}>{k.type === 'secret' ? 'Gizli' : 'Herkese açık'}</Badge>{k.expires_at && <Badge tone="warn">{fmtDate(k.expires_at)} bitiyor</Badge>}</div>
              <div className="truncate text-[12.5px] text-ink-2"><span className="font-mono">{k.prefix}…</span> · {k.last_used_at ? `son kullanım ${ago(k.last_used_at)}${k.last_used_ip ? ` (${k.last_used_ip})` : ''}` : 'hiç kullanılmadı'}</div>
            </div>
            {can('projects.keys') && <Menu items={[
              { label: 'Düzenle', icon: I.edit, onSelect: () => setEditing(k) },
              { label: 'Yenile (24 saat geçiş)', icon: I.refresh, onSelect: async () => { if (await confirm({ title: 'Anahtar yenilensin mi?', message: 'Yeni anahtar üretilir. Eski anahtar 24 saat daha çalışır, sonra kapanır; bu sürede projelerinizi güncelleyin.', confirmText: 'Yenile' })) rotate.mutate({ id: k.id, grace: 24 }); } },
              'sep',
              { label: 'İptal et', icon: I.blocked, danger: true, onSelect: async () => { if (await confirm({ title: `"${k.name}" iptal edilsin mi?`, message: 'Bu anahtarı kullanan istekler hemen reddedilir. Geri alınamaz.', confirmText: 'İptal et', danger: true })) revoke.mutate(k.id); } },
            ]} />}
          </div>
        ))}
      </Group>
      {!!revoked.length && (
        <Group title="İptal edilenler">
          {revoked.map((k: any) => <Row key={k.id} title={<span className="text-ink-2">{k.name}</span>} subtitle={<span className="font-mono">{k.prefix}…</span>} trailing={<span className="text-[12.5px]">{fmtDate(k.revoked_at)}</span>} />)}
        </Group>
      )}
      <QuickStart />
      <KeySheet open={creating} projectId={p.id} onClose={() => setCreating(false)} onCreated={(key) => { setReveal(key); void refresh(); }} />
      {editing && <KeySheet open projectId={p.id} keyData={editing} onClose={() => setEditing(null)} onCreated={() => void refresh()} />}
      <SecretReveal open={!!reveal} title="API anahtarı" secret={reveal} onClose={() => setReveal(null)} />
    </div>
  );
}

function QuickStart() {
  const { state } = useSession();
  const base = (state?.site?.apiUrl || 'https://api.alanadiniz.com').replace(/\/+$/, '');
  return (
    <Group title="Hızlı başlangıç" footer="API adresinizi Ayarlar → Genel bölümünden tanımlayın; dokümantasyon /docs adresindedir.">
      <div className="flex flex-col gap-3 p-4 text-[13.5px]">
        <div className="text-ink-2">Anlık fiyat:</div>
        <pre className="overflow-x-auto rounded-xl bg-surface-2 p-3 font-mono text-[12px]">{`curl -H "Authorization: Bearer ANAHTAR" "${base}/v1/quotes?symbols=USDTRY,GAUTRY,BTCUSDT"`}</pre>
        <div className="text-ink-2">Canlı akış (WebSocket):</div>
        <pre className="overflow-x-auto rounded-xl bg-surface-2 p-3 font-mono text-[12px]">{`const ws = new WebSocket("${base.replace('http', 'ws')}/v1/stream?apikey=ANAHTAR");\nws.onopen = () => ws.send(JSON.stringify({ op: "subscribe", channels: ["quotes:USDTRY", "candles:BTCUSDT:1m"] }));\nws.onmessage = (e) => console.log(JSON.parse(e.data));`}</pre>
      </div>
    </Group>
  );
}

function KeySheet({ open, onClose, projectId, keyData, onCreated }: { open: boolean; onClose: () => void; projectId: string; keyData?: any; onCreated: (key: string) => void }) {
  const editing = !!keyData;
  const [f, setF] = useState(() => ({
    name: keyData?.name ?? '', type: keyData?.type ?? 'secret', scopes: keyData?.scopes ?? ['symbols', 'quotes', 'candles', 'stream', 'news', 'convert', 'udf'],
    allowed_origins: keyData?.allowed_origins ?? [], allowed_ips: keyData?.allowed_ips ?? [], expires_at: keyData?.expires_at ? keyData.expires_at.slice(0, 10) : '',
    limits: keyData?.limits ?? {},
  }));
  const save = useMutation({
    mutationFn: () => {
      const body: any = { name: f.name, scopes: f.scopes, allowed_origins: f.allowed_origins, allowed_ips: f.allowed_ips, expires_at: f.expires_at ? new Date(f.expires_at + 'T23:59:59').toISOString() : null, limits: f.limits };
      return editing ? patch(`/api/keys/${keyData.id}`, body) : post(`/api/projects/${projectId}/keys`, { ...body, type: f.type });
    },
    onSuccess: (r: any) => { toast.success(editing ? 'Anahtar güncellendi' : 'Anahtar oluşturuldu'); onClose(); if (!editing && r.key) onCreated(r.key); else onCreated(''); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const toggleScope = (s: string) => setF({ ...f, scopes: f.scopes.includes(s) ? f.scopes.filter((x: string) => x !== s) : [...f.scopes, s] });
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title={editing ? 'Anahtarı düzenle' : 'Yeni API anahtarı'} size="md"
      footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button loading={save.isPending} disabled={!f.name || !f.scopes.length || (f.type === 'public' && !f.allowed_origins.length)} onClick={() => save.mutate()}>{editing ? 'Kaydet' : 'Oluştur'}</Button></>}>
      <div className="flex flex-col gap-5">
        <Field label="Ad"><TextInput value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Ör. Sunucu, Web sitesi, iOS uygulaması" autoFocus /></Field>
        {!editing && (
          <Field label="Tür" hint={f.type === 'secret' ? 'Sunucunuzdan kullanılır, kimseyle paylaşılmaz.' : 'Tarayıcı ve mobil uygulamalar için. Yalnızca izinli sitelerden/uygulamalardan çalışır.'}>
            <Segmented value={f.type} onChange={(v) => setF({ ...f, type: v })} options={[{ value: 'secret', label: 'Gizli (sunucu)', icon: I.lock }, { value: 'public', label: 'Herkese açık', icon: I.globe }]} />
          </Field>
        )}
        <Field label="Yetkiler">
          <div className="flex flex-wrap gap-2">{Object.entries(SCOPE_LABEL).map(([s, l]) => <button key={s} type="button" onClick={() => toggleScope(s)} className={cn('h-9 rounded-full px-3.5 text-[13.5px] font-semibold', f.scopes.includes(s) ? 'bg-accent text-on-accent' : 'bg-surface-2 text-ink-2')}>{l}</button>)}</div>
        </Field>
        <Field label="İzinli siteler / uygulamalar" optional={f.type === 'secret'} hint="https://site.com, *.site.com ya da mobil için app:com.sirket.uygulama (istekte X-App-Id başlığı)"><TagInput value={f.allowed_origins} onChange={(v) => setF({ ...f, allowed_origins: v })} placeholder="https://site.com" /></Field>
        <Field label="İzinli IP adresleri" optional hint="Boşsa her IP. Sunucu anahtarlarını sunucu IP'nize kilitlemeniz önerilir."><TagInput value={f.allowed_ips} onChange={(v) => setF({ ...f, allowed_ips: v })} placeholder="203.0.113.10 veya 10.0.0.0/8" /></Field>
        <Field label="Bitiş tarihi" optional><TextInput type="date" value={f.expires_at} onChange={(e) => setF({ ...f, expires_at: e.target.value })} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Dakikalık limit" optional hint="Boş: proje limiti"><NumberInput value={f.limits.rpm ?? null} onChange={(v) => setF({ ...f, limits: { ...f.limits, rpm: v } })} /></Field>
          <Field label="Günlük limit" optional hint="Boş: proje limiti"><NumberInput value={f.limits.rpd ?? null} onChange={(v) => setF({ ...f, limits: { ...f.limits, rpd: v } })} /></Field>
        </div>
      </div>
    </Sheet>
  );
}

function Usage({ id }: { id: string }) {
  const [range, setRange] = useState<'1h' | '24h' | '7d' | '30d'>('24h');
  const q = useQuery({ queryKey: ['project-usage', id, range], queryFn: () => get(`/api/projects/${id}/usage`, { range }), refetchInterval: 30_000 });
  const d = q.data;
  return (
    <div className="flex flex-col gap-6">
      <Segmented value={range} onChange={setRange} options={[{ value: '1h', label: '1 saat' }, { value: '24h', label: '24 saat' }, { value: '7d', label: '7 gün' }, { value: '30d', label: '30 gün' }]} />
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Card><div className="text-[13px] font-semibold text-ink-2">İstek</div><div className="mt-2 text-[24px] font-extrabold tabular">{d ? fmtCompact(d.totals.requests) : '—'}</div></Card>
        <Card><div className="text-[13px] font-semibold text-ink-2">Hata</div><div className="mt-2 text-[24px] font-extrabold tabular">{d ? fmtNum(d.totals.errors) : '—'}</div></Card>
        <Card><div className="text-[13px] font-semibold text-ink-2">p95 gecikme</div><div className="mt-2 text-[24px] font-extrabold tabular">{d?.totals.p95 != null ? `${d.totals.p95} ms` : '—'}</div></Card>
        <Card><div className="text-[13px] font-semibold text-ink-2">p50 gecikme</div><div className="mt-2 text-[24px] font-extrabold tabular">{d?.totals.p50 != null ? `${d.totals.p50} ms` : '—'}</div></Card>
      </div>
      <Card><h2 className="mb-3 text-[16px] font-bold">İstekler</h2>{d ? <TimeChart data={d.series} series={[{ key: 'requests', label: 'İstek' }, { key: 'errors', label: 'Hata', slot: 7 }]} height={220} /> : <Skeleton className="h-[220px]" />}</Card>
      <Card><h2 className="mb-4 text-[16px] font-bold">En çok kullanılan uç noktalar</h2><BarList items={(d?.endpoints ?? []).map((e: any) => ({ key: e.endpoint, label: <span className="font-mono text-[13px]">{e.endpoint}</span>, value: e.requests, sub: e.p95 ? `p95 ${e.p95} ms` : undefined }))} /></Card>
    </div>
  );
}

function ProjectSettings({ p }: { p: any }) {
  const qc = useQueryClient();
  const can = useCan();
  const classes = useAssetClasses();
  const f = useForm({
    name: p.name, description: p.description, website: p.website ?? '', logo_light: p.logo_light, logo_dark: p.logo_dark, color: p.color, status: p.status,
    limits: p.limits ?? {}, allowed_origins: p.allowed_origins, allowed_ips: p.allowed_ips, allowed_asset_classes: p.allowed_asset_classes, notes: p.notes,
  }, async (v) => { await patch(`/api/projects/${p.id}`, v); await qc.invalidateQueries({ queryKey: ['project', p.id] }); await qc.invalidateQueries({ queryKey: ['projects'] }); }, { label: 'Proje ayarları' });
  const v = f.values;
  const lim = v.limits;
  const setLim = (k: string, x: number | null) => f.set({ limits: { ...lim, [k]: x } });
  const ed = can('projects.edit');
  return (
    <div className="flex flex-col gap-7">
      <Group title="Kimlik">
        <div className="flex flex-col gap-4 p-4">
          <LogoPair name={v.name} light={v.logo_light} dark={v.logo_dark} color={v.color} onChange={(light, dark) => f.set({ logo_light: light, logo_dark: dark })} />
          <Field label="Ad"><TextInput value={v.name} onChange={(e) => f.setField('name', e.target.value)} disabled={!ed} /></Field>
          <Field label="Web sitesi" optional error={f.error('website')}><TextInput value={v.website ?? ''} onChange={(e) => f.setField('website', e.target.value)} disabled={!ed} placeholder="https://" inputMode="url" /></Field>
          <Field label="Açıklama" optional><TextArea value={v.description} onChange={(e) => f.setField('description', e.target.value)} disabled={!ed} /></Field>
        </div>
      </Group>
      <Group title="Durum">
        <SettingRow title="Proje aktif" description="Duraklatılırsa tüm anahtarları geçici olarak reddedilir."><Switch checked={v.status === 'active'} onChange={(x) => f.setField('status', x ? 'active' : 'paused')} disabled={!ed} label="Aktif" /></SettingRow>
      </Group>
      <Group title="Limitler" footer="Boş bırakılan limitler Ayarlar → API bölümündeki varsayılanları kullanır. Anahtara özel limit, proje limitinden önce gelir.">
        <SettingRow title="Dakikalık istek"><NumberInput value={lim.rpm ?? null} onChange={(x) => setLim('rpm', x)} placeholder="Varsayılan" /></SettingRow>
        <SettingRow title="Günlük istek"><NumberInput value={lim.rpd ?? null} onChange={(x) => setLim('rpd', x)} placeholder="Varsayılan" /></SettingRow>
        <SettingRow title="Eşzamanlı canlı bağlantı" description="Anahtar başına WebSocket bağlantısı"><NumberInput value={lim.wsConnections ?? null} onChange={(x) => setLim('wsConnections', x)} placeholder="Varsayılan" /></SettingRow>
        <SettingRow title="Bağlantı başına abonelik"><NumberInput value={lim.wsSubscriptions ?? null} onChange={(x) => setLim('wsSubscriptions', x)} placeholder="Varsayılan" /></SettingRow>
      </Group>
      <Group title="Erişim kısıtları" footer="Buradaki kısıtlar projenin tüm anahtarlarına eklenir.">
        <div className="flex flex-col gap-4 p-4">
          <Field label="İzinli siteler" optional><TagInput value={v.allowed_origins} onChange={(x) => f.setField('allowed_origins', x)} placeholder="https://site.com" /></Field>
          <Field label="İzinli IP adresleri" optional><TagInput value={v.allowed_ips} onChange={(x) => f.setField('allowed_ips', x)} placeholder="203.0.113.10" /></Field>
          <Field label="Erişilebilen varlık sınıfları" hint="Hiçbiri seçili değilse tümüne erişir.">
            <div className="flex flex-wrap gap-2">{(classes.data ?? []).map((c) => { const on = v.allowed_asset_classes.includes(c.id); return <button key={c.id} type="button" disabled={!ed} onClick={() => f.setField('allowed_asset_classes', on ? v.allowed_asset_classes.filter((x: string) => x !== c.id) : [...v.allowed_asset_classes, c.id])} className={cn('h-9 rounded-full px-3.5 text-[13.5px] font-semibold', on ? 'bg-accent text-on-accent' : 'bg-surface-2 text-ink-2')}>{c.name}</button>; })}</div>
          </Field>
        </div>
      </Group>
      <Group title="Notlar"><div className="p-4"><TextArea value={v.notes} onChange={(e) => f.setField('notes', e.target.value)} disabled={!ed} placeholder="Yalnızca panelde görünür" /></div></Group>
    </div>
  );
}
