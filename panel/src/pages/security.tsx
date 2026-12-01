import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { del, get, post, ApiError } from '../lib/api';
import { useCan } from '../lib/session';
import { ago, fmtDateTime, fmtNum } from '../lib/format';
import { Badge, Button, Card, Empty, Field, Group, NumberInput, PageHeader, Row, Segmented, Select, Skeleton, SkeletonList, Status, TextInput, cn } from '../ui/core';
import { Icon, I } from '../ui/icons';
import { Sheet, useConfirm } from '../ui/sheet';
import { TimeChart } from '../ui/charts';
import { ProtectionSettings } from './settings';

const KIND: Record<string, string> = { rate_ip: 'Aşırı istek', rate_key: 'Anahtar limiti zorlama', bad_key: 'Geçersiz anahtar', not_found: 'Tarama (404)', bad_request: 'Hatalı istek', ws_abuse: 'WebSocket kötüye kullanım', scan: 'Zafiyet taraması', origin: 'İzinsiz köken', admin_login_failed: 'Panel giriş hatası' };
const REMOTE: Record<string, { tone: any; label: string }> = { pending: { tone: 'warn', label: 'Gönderiliyor' }, synced: { tone: 'good', label: 'Sunucu + Cloudflare' }, failed: { tone: 'bad', label: 'Senkron hatası' }, removing: { tone: 'warn', label: 'Kaldırılıyor' }, removed: { tone: 'neutral', label: 'Kaldırıldı' }, skipped: { tone: 'muted', label: 'IP API kapalı' } };

export default function Security() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') ?? 'blocks') as 'blocks' | 'events' | 'rules' | 'settings';
  const setTab = (v: string) => setParams({ tab: v }, { replace: true });
  const can = useCan();
  const ov = useQuery({ queryKey: ['sec-overview'], queryFn: () => get('/api/security/overview'), refetchInterval: 10_000 });
  const [blocking, setBlocking] = useState(false);
  const d = ov.data;
  return (
    <>
      <PageHeader title="Engelleme" subtitle="Aşırı istek atan, anahtar deneyen veya tarama yapan IP'ler otomatik engellenir. Ağır vakalar sunucu ve Cloudflare seviyesine taşınır."
        actions={can('security.edit') && <Button icon={I.blocked} onClick={() => setBlocking(true)}>IP engelle</Button>} />
      <div className="mb-6 grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Card><div className="text-[13px] font-semibold text-ink-2">Aktif engel</div><div className="mt-2 text-[24px] font-extrabold tabular">{d ? fmtNum(d.counts.active) : '—'}</div><div className="text-[12.5px] text-ink-3">{d ? `${d.counts.server} sunucu seviyesinde` : ' '}</div></Card>
        <Card><div className="text-[13px] font-semibold text-ink-2">Son 24 saat</div><div className="mt-2 text-[24px] font-extrabold tabular">{d ? fmtNum(d.counts.last24h) : '—'}</div><div className="text-[12.5px] text-ink-3">{d ? `${d.counts.auto24h} otomatik` : ' '}</div></Card>
        <Card><div className="text-[13px] font-semibold text-ink-2">Akıllı koruma</div><div className="mt-2"><Status tone={d?.protection.enabled ? (d.protection.mode === 'block' ? 'good' : 'warn') : 'bad'} label={!d ? '—' : !d.protection.enabled ? 'Kapalı' : d.protection.mode === 'block' ? 'Engelliyor' : 'Yalnızca izliyor'} /></div><div className="mt-1 text-[12.5px] text-ink-3">Ayarlar sekmesinden</div></Card>
        <Card><div className="text-[13px] font-semibold text-ink-2">IP Management API</div><div className="mt-2"><Status tone={d?.ipApi.enabled && d.ipApi.configured ? 'good' : 'neutral'} label={!d ? '—' : d.ipApi.enabled && d.ipApi.configured ? 'Bağlı' : 'Kapalı'} /></div><div className="mt-1 text-[12.5px] text-ink-3">{d?.counts.sync_failed ? `${d.counts.sync_failed} senkron hatası` : 'Sunucu + Cloudflare engeli'}</div></Card>
      </div>
      {d?.yourIp && <p className="mb-4 px-1 text-[13px] text-ink-3">Sizin IP adresiniz: <span className="font-mono font-semibold text-ink-2">{d.yourIp}</span> (kendinizi engelleyemezsiniz)</p>}
      <div className="mb-6 overflow-x-auto"><Segmented tabs value={tab} onChange={setTab} options={[{ value: 'blocks', label: 'Engeller' }, { value: 'events', label: 'Olaylar' }, { value: 'rules', label: 'İzin / yasak listesi' }, { value: 'settings', label: 'Ayarlar' }]} /></div>
      {tab === 'blocks' && <Blocks />}
      {tab === 'events' && <Events overview={d} />}
      {tab === 'rules' && <Rules />}
      {tab === 'settings' && <ProtectionSettings />}
      <BlockSheet open={blocking} onClose={() => setBlocking(false)} />
    </>
  );
}

function Blocks() {
  const [status, setStatus] = useState<'active' | 'history'>('active');
  const [q, setQ] = useState('');
  const can = useCan();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const list = useQuery({ queryKey: ['blocks', status, q], queryFn: () => get<any[]>('/api/security/blocks', { status, q }), refetchInterval: 10_000 });
  const lift = useMutation({ mutationFn: (id: string) => del(`/api/security/blocks/${id}`), onSuccess: () => { toast.success('Engel kaldırıldı'); void qc.invalidateQueries({ queryKey: ['blocks'] }); void qc.invalidateQueries({ queryKey: ['sec-overview'] }); }, onError: (e: ApiError) => toast.error(e.message) });
  const retry = useMutation({ mutationFn: (id: string) => post(`/api/security/blocks/${id}/retry`), onSuccess: () => toast.success('Tekrar denenecek'), onError: (e: ApiError) => toast.error(e.message) });
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 sm:flex-row"><Segmented value={status} onChange={setStatus} options={[{ value: 'active', label: 'Aktif' }, { value: 'history', label: 'Geçmiş' }]} /><TextInput leading={I.search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="IP veya sebep ara" className="sm:flex-1" /></div>
      {list.isLoading ? <SkeletonList rows={5} /> : !list.data?.length ? <Empty icon={I.shield} title={status === 'active' ? 'Aktif engel yok' : 'Kayıt yok'} text="Akıllı koruma şüpheli IP'leri otomatik engeller." /> : (
        <div className="overflow-hidden rounded-[var(--radius-group)] bg-surface divide-y divide-line">
          {list.data.map((b) => {
            const r = b.remote_status ? REMOTE[b.remote_status] : null;
            return (
              <div key={b.id} className="flex items-start gap-3 px-4 py-3">
                <span className={cn('mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full', b.level === 'server' ? 'bg-down-soft text-down' : 'bg-warn-soft text-warn')}><Icon icon={I.blocked} size={18} /></span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2"><span className="font-mono text-[14.5px] font-semibold">{b.ip}</span><Badge tone={b.source === 'auto' ? 'info' : 'neutral'}>{b.source === 'auto' ? 'Otomatik' : 'Elle'}</Badge><Badge tone={b.level === 'server' ? 'bad' : 'warn'}>{b.level === 'server' ? 'Sunucu + Cloudflare' : 'Uygulama'}</Badge>{r && b.level === 'server' && <Status tone={r.tone} label={r.label} />}</div>
                  <div className="mt-0.5 text-[13px] text-ink-2">{b.reason}</div>
                  <div className="mt-0.5 text-[12px] text-ink-3">{fmtDateTime(b.created_at)} · {b.lifted_at ? `kaldırıldı ${ago(b.lifted_at)} (${b.lift_reason ?? ''})` : b.expires_at ? `${ago(b.expires_at)} bitiyor` : 'kalıcı'}{b.created_by_email ? ` · ${b.created_by_email}` : ''}</div>
                  {b.remote_error && <div className="mt-1 text-[12px] text-down">{b.remote_error}</div>}
                </div>
                {can('security.edit') && !b.lifted_at && (
                  <div className="flex shrink-0 gap-1">
                    {b.remote_status === 'failed' && <Button size="sm" variant="secondary" onClick={() => retry.mutate(b.id)}>Tekrar dene</Button>}
                    <Button size="sm" variant="secondary" onClick={async () => { if (await confirm({ title: `${b.ip} engeli kaldırılsın mı?`, message: b.level === 'server' ? 'Sunucu ve Cloudflare engeli de kaldırılır (başka bir engel yoksa).' : undefined, confirmText: 'Kaldır' })) lift.mutate(b.id); }}>Kaldır</Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function BlockSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ ip: '', level: 'app' as 'app' | 'server', minutes: 1440 as number | null, reason: '' });
  const run = useMutation({
    mutationFn: () => post('/api/security/blocks', f),
    onSuccess: () => { toast.success(`${f.ip} engellendi`); void qc.invalidateQueries({ queryKey: ['blocks'] }); void qc.invalidateQueries({ queryKey: ['sec-overview'] }); onClose(); setF({ ip: '', level: 'app', minutes: 1440, reason: '' }); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title="IP engelle" size="sm" footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button variant="danger" loading={run.isPending} disabled={!f.ip || f.reason.length < 2} onClick={() => run.mutate()}>Engelle</Button></>}>
      <div className="flex flex-col gap-4">
        <Field label="IP adresi" hint="Tek IPv4 veya IPv6 (aralık desteklenmez)"><TextInput value={f.ip} onChange={(e) => setF({ ...f, ip: e.target.value.trim() })} mono placeholder="203.0.113.50" autoFocus /></Field>
        <Field label="Seviye" hint={f.level === 'app' ? 'Yalnızca bu API engeller; hızlı ve geri alınabilir.' : 'IP Management API ile sunucu firewall ve Cloudflare\'deki tüm sitelerinizde engellenir.'}>
          <Segmented value={f.level} onChange={(v) => setF({ ...f, level: v })} options={[{ value: 'app', label: 'Uygulama' }, { value: 'server', label: 'Sunucu + Cloudflare' }]} />
        </Field>
        <Field label="Süre">
          <Select value={f.minutes == null ? 'perm' : String(f.minutes)} onChange={(v) => setF({ ...f, minutes: v === 'perm' ? null : Number(v) })} options={[{ value: '30', label: '30 dakika' }, { value: '1440', label: '24 saat' }, { value: '10080', label: '7 gün' }, { value: '43200', label: '30 gün' }, { value: 'perm', label: 'Kalıcı' }]} />
        </Field>
        <Field label="Sebep"><TextInput value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Ör. veri kazıma girişimi" /></Field>
      </div>
    </Sheet>
  );
}

function Events({ overview }: { overview: any }) {
  const [ip, setIp] = useState('');
  const list = useQuery({ queryKey: ['sec-events', ip], queryFn: () => get<any[]>('/api/security/events', { ip, limit: 200 }), refetchInterval: 15_000 });
  return (
    <div className="flex flex-col gap-6">
      {overview && <Card><h2 className="mb-3 text-[16px] font-bold">Güvenlik olayları (24 saat)</h2><TimeChart data={overview.series} series={[{ key: 'v', label: 'Olay', slot: 7 }]} height={170} /></Card>}
      {overview?.top?.length > 0 && (
        <Group title="En çok olay üreten IP'ler">
          {overview.top.map((t: any) => <Row key={t.ip} onClick={() => setIp(t.ip)} title={<span className="font-mono">{t.ip}</span>} subtitle={t.kinds.map((k: string) => KIND[k] ?? k).join(', ')} trailing={<span className="tabular font-semibold text-ink">{fmtNum(t.events)}</span>} />)}
        </Group>
      )}
      <div className="flex gap-2"><TextInput leading={I.search} value={ip} onChange={(e) => setIp(e.target.value.trim())} placeholder="IP adresine göre filtrele" className="flex-1" mono />{ip && <Button variant="secondary" onClick={() => setIp('')}>Temizle</Button>}</div>
      <Group title="Son olaylar">
        {list.isLoading ? <div className="p-4"><Skeleton className="h-10" /></div> : !list.data?.length ? <div className="px-4 py-6 text-center text-[14px] text-ink-2">Olay yok.</div> : list.data.map((e) => (
          <Row key={e.id} title={<span className="flex items-center gap-2"><span className="font-mono">{e.ip}</span><Badge tone="warn">{KIND[e.kind] ?? e.kind}</Badge></span>} subtitle={`${fmtDateTime(e.ts)}${e.path ? ` · ${e.path}` : ''}${e.project_name ? ` · ${e.project_name}` : ''}`} />
        ))}
      </Group>
    </div>
  );
}

function Rules() {
  const can = useCan();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['ip-rules'], queryFn: () => get<any[]>('/api/security/rules') });
  const [f, setF] = useState({ ip: '', kind: 'allow' as 'allow' | 'deny', note: '' });
  const add = useMutation({ mutationFn: () => post('/api/security/rules', f), onSuccess: () => { toast.success('Kural eklendi'); setF({ ip: '', kind: f.kind, note: '' }); void qc.invalidateQueries({ queryKey: ['ip-rules'] }); }, onError: (e: ApiError) => toast.error(e.message) });
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/security/rules/${id}`), onSuccess: () => { toast.success('Kural silindi'); void qc.invalidateQueries({ queryKey: ['ip-rules'] }); } });
  return (
    <div className="flex flex-col gap-6">
      {can('security.edit') && (
        <Group title="Kural ekle" footer="İzin listesindeki adresler hiçbir zaman engellenmez ve hız limitine takılmaz (ör. kendi sunucularınız). Yasak listesindekiler kalıcı olarak reddedilir. CIDR aralığı yazılabilir.">
          <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-[1fr_auto]">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <TextInput value={f.ip} onChange={(e) => setF({ ...f, ip: e.target.value.trim() })} mono placeholder="203.0.113.10 veya 10.0.0.0/8" />
              <TextInput value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Not (ör. haber sitesi sunucusu)" />
            </div>
            <div className="flex gap-2"><Segmented value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[{ value: 'allow', label: 'İzin' }, { value: 'deny', label: 'Yasak' }]} /><Button disabled={!f.ip} loading={add.isPending} onClick={() => add.mutate()}>Ekle</Button></div>
          </div>
        </Group>
      )}
      {(['allow', 'deny'] as const).map((k) => (
        <Group key={k} title={k === 'allow' ? 'İzin listesi' : 'Yasak listesi'}>
          {!(list.data ?? []).filter((r) => r.kind === k).length ? <div className="px-4 py-5 text-center text-[14px] text-ink-2">Boş</div> : (list.data ?? []).filter((r) => r.kind === k).map((r) => (
            <Row key={r.id} title={<span className="font-mono">{r.ip}</span>} subtitle={r.note || `${fmtDateTime(r.created_at)}${r.created_by_email ? ` · ${r.created_by_email}` : ''}`} trailing={can('security.edit') && <Button size="sm" variant="plain" onClick={() => remove.mutate(r.id)}>Sil</Button>} />
          ))}
        </Group>
      ))}
    </div>
  );
}

export { NumberInput };
