import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { del, get, patch, post, ApiError } from '../lib/api';
import { useCan } from '../lib/session';
import { ago, duration, fmtDateTime, initials, hashColor } from '../lib/format';
import { Badge, Button, Empty, Field, Group, IconButton, Menu, NumberInput, PageHeader, Row, Segmented, Select, SettingRow, SkeletonList, Status, Switch, TextInput, cn } from '../ui/core';
import { Icon, I, type IconData } from '../ui/icons';
import { Sheet, useConfirm } from '../ui/sheet';
import { useAssetClasses, useProviders } from './symbols';

const CH_ICON: Record<string, IconData> = { email: I.mail, sms: I.message, whatsapp: I.whatsapp, telegram: I.telegram };

function useMeta() { return useQuery({ queryKey: ['notify-meta'], queryFn: () => get('/api/notify/meta'), staleTime: Infinity }); }
function useContacts() { return useQuery({ queryKey: ['notify-contacts'], queryFn: () => get<any[]>('/api/notify/contacts') }); }

export default function Notifications() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'rules';
  const can = useCan();
  const [sheet, setSheet] = useState<'rule' | 'contact' | null>(null);
  const incidents = useQuery({ queryKey: ['incidents', 'open'], queryFn: () => get<any[]>('/api/incidents', { status: 'open' }), refetchInterval: 15_000 });
  const open = incidents.data?.length ?? 0;
  return (
    <>
      <PageHeader title="Bildirimler" subtitle="Bir şey uzun süre durursa kime, hangi kanaldan ve hangi konuyla haber verileceğini belirleyin."
        actions={can('notifications.edit') && (tab === 'contacts' ? <Button icon={I.userAdd} onClick={() => setSheet('contact')}>Kişi ekle</Button> : tab === 'rules' ? <Button icon={I.add} onClick={() => setSheet('rule')}>Kural ekle</Button> : null)} />
      <div className="mb-6 overflow-x-auto"><Segmented tabs value={tab} onChange={(v) => setParams({ tab: v }, { replace: true })} options={[
        { value: 'rules', label: 'Kurallar' }, { value: 'contacts', label: 'Kişiler' }, { value: 'incidents', label: open ? `Açık sorunlar (${open})` : 'Sorunlar' }, { value: 'deliveries', label: 'Gönderimler' },
      ]} /></div>
      {tab === 'rules' && <Rules onAdd={() => setSheet('rule')} />}
      {tab === 'contacts' && <Contacts onAdd={() => setSheet('contact')} />}
      {tab === 'incidents' && <Incidents />}
      {tab === 'deliveries' && <Deliveries />}
      <RuleSheet open={sheet === 'rule'} onClose={() => setSheet(null)} />
      <ContactSheet open={sheet === 'contact'} onClose={() => setSheet(null)} />
    </>
  );
}

function Rules({ onAdd }: { onAdd: () => void }) {
  const can = useCan();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const meta = useMeta();
  const contacts = useContacts();
  const q = useQuery({ queryKey: ['notify-rules'], queryFn: () => get<any[]>('/api/notify/rules') });
  const [edit, setEdit] = useState<any>(null);
  const toggle = useMutation({ mutationFn: (r: { id: string; enabled: boolean }) => patch(`/api/notify/rules/${r.id}`, { enabled: r.enabled }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['notify-rules'] }) });
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/notify/rules/${id}`), onSuccess: () => { toast.success('Kural silindi'); void qc.invalidateQueries({ queryKey: ['notify-rules'] }); } });
  if (q.isLoading) return <SkeletonList rows={4} />;
  if (!q.data?.length) return <Empty icon={I.bell} title="Henüz bildirim kuralı yok" text="Örneğin: bir sağlayıcı 5 dakika çalışmazsa size WhatsApp'tan, ekibinize e-postayla haber verilsin." action={can('notifications.edit') && <Button icon={I.add} onClick={onAdd}>Kural ekle</Button>} />;
  return (
    <>
      <Group footer="Aynı sorun için bekleme süresi dolmadan yeni bildirim gönderilmez. Sorun düzelince isterseniz 'düzeldi' bildirimi de gider.">
        {q.data.map((r) => {
          const t = meta.data?.types.find((x: any) => x.id === r.event_type);
          const names = r.contact_ids.map((id: string) => contacts.data?.find((c) => c.id === id)?.name).filter(Boolean);
          return (
            <div key={r.id} className="flex items-center gap-3 px-4 py-3">
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => can('notifications.edit') && setEdit(r)}>
                <div className="text-[15px] font-semibold">{r.name}</div>
                <div className="mt-0.5 text-[12.5px] text-ink-2">{t?.label ?? r.event_type}</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {r.channels.map((c: string) => <Badge key={c} icon={CH_ICON[c]}>{meta.data?.channels.find((x: any) => x.id === c)?.label ?? c}</Badge>)}
                  <span className="text-[12px] text-ink-3">{names.length ? names.join(', ') : 'Kişi yok'}</span>
                </div>
              </button>
              {can('notifications.edit') && <>
                <Switch checked={r.enabled} onChange={(v) => toggle.mutate({ id: r.id, enabled: v })} label="Kural açık" />
                <Menu items={[{ label: 'Düzenle', icon: I.edit, onSelect: () => setEdit(r) }, 'sep', { label: 'Sil', icon: I.trash, danger: true, onSelect: async () => { if (await confirm({ title: `"${r.name}" silinsin mi?`, confirmText: 'Sil', danger: true })) remove.mutate(r.id); } }]} />
              </>}
            </div>
          );
        })}
      </Group>
      {edit && <RuleSheet open rule={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function ParamInput({ p, value, onChange }: { p: any; value: any; onChange: (v: any) => void }) {
  const providers = useProviders();
  const classes = useAssetClasses();
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get<any[]>('/api/projects'), enabled: p.type === 'project' });
  const symbols = useQuery({ queryKey: ['symbols-lite'], queryFn: () => get<any>('/api/symbols', { limit: 500 }), enabled: p.type === 'symbol', staleTime: 60_000 });
  if (p.type === 'number') return <NumberInput value={value ?? p.default ?? null} onChange={onChange} />;
  if (p.type === 'select') return <Select value={value ?? p.default} onChange={onChange} options={p.options} />;
  const opts = p.type === 'provider' ? (providers.data ?? []).map((x) => ({ value: String(x.id), label: x.name }))
    : p.type === 'assetClass' ? (classes.data ?? []).map((x) => ({ value: x.id, label: x.name }))
      : p.type === 'project' ? (projects.data ?? []).map((x) => ({ value: x.id, label: x.name }))
        : p.type === 'symbol' ? ((symbols.data?.items ?? symbols.data ?? []) as any[]).map((x) => ({ value: String(x.id), label: x.code })) : [];
  return <Select value={value == null ? '' : String(value)} onChange={(v) => onChange(v === '' ? null : p.type === 'provider' || p.type === 'symbol' ? Number(v) : v)} options={[{ value: '', label: 'Tümü' }, ...opts]} />;
}

function RuleSheet({ open, onClose, rule }: { open: boolean; onClose: () => void; rule?: any }) {
  const qc = useQueryClient();
  const meta = useMeta();
  const contacts = useContacts();
  const blank = { name: '', event_type: 'provider_down', params: {}, channels: ['email'], contact_ids: [] as string[], subject: '', cooldown_minutes: 30, notify_recovery: true, enabled: true };
  const [f, setF] = useState<any>(blank);
  useEffect(() => { if (open) setF(rule ? { ...rule } : blank); }, [open, rule]); // eslint-disable-line react-hooks/exhaustive-deps
  const type = meta.data?.types.find((t: any) => t.id === f.event_type);
  const save = useMutation({
    mutationFn: () => {
      const body = { name: f.name || type?.label, event_type: f.event_type, params: f.params, channels: f.channels, contact_ids: f.contact_ids, subject: f.subject, cooldown_minutes: f.cooldown_minutes, notify_recovery: f.notify_recovery, enabled: f.enabled };
      return rule ? patch(`/api/notify/rules/${rule.id}`, body) : post('/api/notify/rules', body);
    },
    onSuccess: () => { toast.success(rule ? 'Kural güncellendi' : 'Kural eklendi'); void qc.invalidateQueries({ queryKey: ['notify-rules'] }); onClose(); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  const toggle = (k: 'channels' | 'contact_ids', v: string) => setF({ ...f, [k]: f[k].includes(v) ? f[k].filter((x: string) => x !== v) : [...f[k], v] });
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title={rule ? 'Kuralı düzenle' : 'Yeni bildirim kuralı'} size="md"
      footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button loading={save.isPending} disabled={!f.channels.length || !f.contact_ids.length} onClick={() => save.mutate()}>{rule ? 'Kaydet' : 'Ekle'}</Button></>}>
      <div className="flex flex-col gap-5">
        <Field label="Ne olduğunda?" hint={type?.description}>
          <Select value={f.event_type} onChange={(v) => setF({ ...f, event_type: v, params: {} })} options={(meta.data?.types ?? []).map((t: any) => ({ value: t.id, label: t.label }))} />
        </Field>
        {!!type?.params.length && (
          <div className="grid grid-cols-1 gap-4 rounded-2xl bg-surface-2 p-4 sm:grid-cols-2">
            {type.params.map((p: any) => <Field key={p.key} label={p.label} hint={p.help}><ParamInput p={p} value={f.params[p.key]} onChange={(v) => setF({ ...f, params: { ...f.params, [p.key]: v } })} /></Field>)}
          </div>
        )}
        <Field label="Hangi kanaldan?">
          <div className="flex flex-wrap gap-2">{(meta.data?.channels ?? []).map((c: any) => <button key={c.id} type="button" onClick={() => toggle('channels', c.id)} className={cn('flex h-10 items-center gap-2 rounded-full px-4 text-[14px] font-semibold', f.channels.includes(c.id) ? 'bg-accent text-on-accent' : 'bg-surface-2 text-ink-2')}><Icon icon={CH_ICON[c.id]} size={17} />{c.label}</button>)}</div>
        </Field>
        <Field label="Kime?" hint={!contacts.data?.length ? 'Önce Kişiler sekmesinden kişi ekleyin.' : undefined}>
          <div className="flex flex-wrap gap-2">{(contacts.data ?? []).map((c) => <button key={c.id} type="button" onClick={() => toggle('contact_ids', c.id)} className={cn('flex h-10 items-center gap-2 rounded-full pl-1.5 pr-4 text-[14px] font-semibold', f.contact_ids.includes(c.id) ? 'bg-accent text-on-accent' : 'bg-surface-2 text-ink-2')}><span className="flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold text-white" style={{ background: hashColor(c.name) }}>{initials(c.name)}</span>{c.name}</button>)}</div>
        </Field>
        <Field label="Konu" optional hint="E-posta konusu ve mesaj başlığı. Boşsa olayın kendi başlığı kullanılır. {title} yazarak olay başlığını ekleyebilirsiniz."><TextInput value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} placeholder="[MarketCore] {title}" /></Field>
        <Field label="Kural adı" optional><TextInput value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={type?.label} /></Field>
        <div className="overflow-hidden rounded-2xl bg-surface-2 divide-y divide-line">
          <div className="flex items-center justify-between gap-3 px-4 py-3"><div><div className="text-[14.5px] font-semibold">Tekrar bekleme süresi</div><div className="text-[12.5px] text-ink-2">Aynı sorun sürerken en fazla bu aralıkla hatırlatılır</div></div><NumberInput value={f.cooldown_minutes} onChange={(v) => setF({ ...f, cooldown_minutes: v ?? 30 })} min={1} suffix="dk" className="w-32" /></div>
          <div className="flex items-center justify-between gap-3 px-4 py-3"><div><div className="text-[14.5px] font-semibold">Düzelince haber ver</div><div className="text-[12.5px] text-ink-2">Sorun bittiğinde "düzeldi" mesajı gönderilir</div></div><Switch checked={f.notify_recovery} onChange={(v) => setF({ ...f, notify_recovery: v })} label="Düzelince haber ver" /></div>
        </div>
      </div>
    </Sheet>
  );
}

function Contacts({ onAdd }: { onAdd: () => void }) {
  const can = useCan();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const q = useContacts();
  const [edit, setEdit] = useState<any>(null);
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/notify/contacts/${id}`), onSuccess: () => { toast.success('Kişi silindi'); void qc.invalidateQueries({ queryKey: ['notify-contacts'] }); } });
  const test = useMutation({ mutationFn: (x: { contactId: string; channel: string }) => post('/api/notify/test', x), onSuccess: (r: any) => (r.ok ? toast.success('Test mesajı gönderildi; durumu Gönderimler sekmesinde izleyebilirsiniz') : toast.error(r.error)), onError: (e: ApiError) => toast.error(e.message) });
  if (q.isLoading) return <SkeletonList rows={3} />;
  if (!q.data?.length) return <Empty icon={I.people} title="Kişi yok" text="Bildirim alacak kişileri e-posta, telefon, WhatsApp veya Telegram bilgileriyle ekleyin." action={can('notifications.edit') && <Button icon={I.userAdd} onClick={onAdd}>Kişi ekle</Button>} />;
  return (
    <>
      <Group footer="Gönderim, Ayarlar → İletişim bölümünde tanımladığınız iletişim servisi (comms hub) üzerinden yapılır.">
        {q.data.map((c) => {
          const chans = [c.email && 'email', c.phone && 'sms', (c.whatsapp || c.phone) && 'whatsapp', c.telegram_chat_id && 'telegram'].filter(Boolean) as string[];
          return (
            <div key={c.id} className="flex items-center gap-3 px-4 py-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[13px] font-bold text-white" style={{ background: hashColor(c.name) }}>{initials(c.name)}</span>
              <button type="button" className="min-w-0 flex-1 text-left" onClick={() => can('notifications.edit') && setEdit(c)}>
                <div className="flex items-center gap-2 text-[15px] font-semibold">{c.name}{!c.enabled && <Badge tone="muted">Kapalı</Badge>}</div>
                <div className="truncate text-[12.5px] text-ink-2">{[c.email, c.phone, c.whatsapp && `WA ${c.whatsapp}`, c.telegram_chat_id && `TG ${c.telegram_chat_id}`].filter(Boolean).join(' · ')}</div>
              </button>
              {can('notifications.edit') && <Menu items={[
                { label: 'Düzenle', icon: I.edit, onSelect: () => setEdit(c) },
                ...chans.map((ch) => ({ label: `Test: ${{ email: 'E-posta', sms: 'SMS', whatsapp: 'WhatsApp', telegram: 'Telegram' }[ch]}`, icon: CH_ICON[ch], onSelect: () => test.mutate({ contactId: c.id, channel: ch }) })),
                'sep',
                { label: 'Sil', icon: I.trash, danger: true, onSelect: async () => { if (await confirm({ title: `${c.name} silinsin mi?`, message: 'Kişi tüm kurallardan da çıkarılır.', confirmText: 'Sil', danger: true })) remove.mutate(c.id); } },
              ]} />}
            </div>
          );
        })}
      </Group>
      {edit && <ContactSheet open contact={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function ContactSheet({ open, onClose, contact }: { open: boolean; onClose: () => void; contact?: any }) {
  const qc = useQueryClient();
  const blank = { name: '', email: '', phone: '', whatsapp: '', telegram_chat_id: '', enabled: true };
  const [f, setF] = useState<any>(blank);
  useEffect(() => { if (open) setF(contact ? { ...blank, ...Object.fromEntries(Object.entries(contact).map(([k, v]) => [k, v ?? ''])) } : blank); }, [open, contact]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => {
      const body = { name: f.name, email: f.email || null, phone: f.phone || null, whatsapp: f.whatsapp || null, telegram_chat_id: f.telegram_chat_id || null, enabled: f.enabled };
      return contact ? patch(`/api/notify/contacts/${contact.id}`, body) : post('/api/notify/contacts', body);
    },
    onSuccess: () => { toast.success(contact ? 'Kişi güncellendi' : 'Kişi eklendi'); void qc.invalidateQueries({ queryKey: ['notify-contacts'] }); onClose(); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title={contact ? contact.name : 'Kişi ekle'} size="sm"
      footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button loading={save.isPending} disabled={!f.name || !(f.email || f.phone || f.whatsapp || f.telegram_chat_id)} onClick={() => save.mutate()}>{contact ? 'Kaydet' : 'Ekle'}</Button></>}>
      <div className="flex flex-col gap-4">
        <Field label="Ad soyad"><TextInput value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="E-posta" optional><TextInput type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="ornek@alanadi.com" /></Field>
        <Field label="Telefon (SMS)" optional hint="Uluslararası biçimde: +905xxxxxxxxx"><TextInput type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="+90 5xx xxx xx xx" /></Field>
        <Field label="WhatsApp" optional hint="Boşsa telefon numarası kullanılır"><TextInput type="tel" value={f.whatsapp} onChange={(e) => setF({ ...f, whatsapp: e.target.value })} placeholder="+90 5xx xxx xx xx" /></Field>
        <Field label="Telegram sohbet kimliği" optional hint="Bota /start yazdıktan sonra alınan chat id"><TextInput value={f.telegram_chat_id} onChange={(e) => setF({ ...f, telegram_chat_id: e.target.value })} mono /></Field>
        <div className="flex items-center justify-between rounded-2xl bg-surface-2 px-4 py-3"><span className="text-[14.5px] font-semibold">Bildirim alsın</span><Switch checked={f.enabled} onChange={(v) => setF({ ...f, enabled: v })} label="Bildirim alsın" /></div>
      </div>
    </Sheet>
  );
}

function Incidents() {
  const can = useCan();
  const qc = useQueryClient();
  const [status, setStatus] = useState<'open' | 'all'>('open');
  const q = useQuery({ queryKey: ['incidents', status], queryFn: () => get<any[]>('/api/incidents', { status }), refetchInterval: 15_000 });
  const resolve = useMutation({ mutationFn: (id: string) => post(`/api/incidents/${id}/resolve`), onSuccess: () => { toast.success('Sorun kapatıldı'); void qc.invalidateQueries({ queryKey: ['incidents'] }); } });
  return (
    <div className="flex flex-col gap-4">
      <Segmented value={status} onChange={setStatus} options={[{ value: 'open', label: 'Açık' }, { value: 'all', label: 'Tümü' }]} />
      {q.isLoading ? <SkeletonList rows={3} /> : !q.data?.length ? <Empty icon={I.checkCircle} title={status === 'open' ? 'Açık sorun yok' : 'Kayıt yok'} text="Kurallarınızın tespit ettiği sorunlar burada görünür." /> : (
        <Group>
          {q.data.map((i) => (
            <Row key={i.id} leading={<span className={cn('flex h-9 w-9 items-center justify-center rounded-full', i.resolved_at ? 'bg-up-soft text-up' : i.severity === 'critical' ? 'bg-down-soft text-down' : 'bg-warn-soft text-warn')}><Icon icon={i.resolved_at ? I.checkCircle : I.alert} size={18} /></span>}
              title={i.title} subtitle={`${fmtDateTime(i.started_at)} · ${i.resolved_at ? `${duration((new Date(i.resolved_at).getTime() - new Date(i.started_at).getTime()) / 1000)} sürdü` : `${ago(i.started_at).replace(' önce', '')} sürüyor`}`}
              trailing={!i.resolved_at && can('notifications.edit') ? <Button size="sm" variant="secondary" onClick={() => resolve.mutate(i.id)}>Kapat</Button> : i.resolved_at ? <Status tone="good" label="Düzeldi" /> : null} />
          ))}
        </Group>
      )}
    </div>
  );
}

const DLV: Record<string, { tone: any; label: string }> = {
  queued: { tone: 'info', label: 'Sırada' }, sent: { tone: 'info', label: 'Gönderildi' }, delivered: { tone: 'good', label: 'İletildi' },
  read: { tone: 'good', label: 'Okundu' }, failed: { tone: 'bad', label: 'Başarısız' }, skipped: { tone: 'muted', label: 'Atlandı' },
};

function Deliveries() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['deliveries'], queryFn: () => get<any[]>('/api/notify/deliveries', { limit: 200 }), refetchInterval: 15_000 });
  const refresh = useMutation({
    mutationFn: (id: string) => post<any>(`/api/notify/deliveries/${id}/refresh`),
    onSuccess: (r) => { toast.success(`Durum: ${DLV[r.status]?.label ?? r.status}`); void qc.invalidateQueries({ queryKey: ['deliveries'] }); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  if (q.isLoading) return <SkeletonList rows={5} />;
  if (!q.data?.length) return <Empty icon={I.send} title="Henüz gönderim yok" text="Kişiler sekmesinden test mesajı göndererek bağlantınızı deneyebilirsiniz." />;
  return (
    <Group footer="Durumlar Communication Hub webhook'u ile anında, webhook yoksa dakikada bir sorgulanarak güncellenir.">
      {q.data.map((d) => {
        const st = DLV[d.status] ?? { tone: 'neutral', label: d.status };
        const pending = d.message_id && d.channel !== 'telegram' && ['queued', 'sent'].includes(d.status);
        return (
          <Row key={d.id} leading={<span className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-2 text-ink-2"><Icon icon={CH_ICON[d.channel] ?? I.send} size={18} /></span>}
            title={d.subject || d.rule_name || 'Bildirim'}
            subtitle={<>
              {fmtDateTime(d.ts)} · {d.contact_name ?? d.target}{d.kind === 'recover' ? ' · düzeldi' : d.kind === 'test' ? ' · test' : ''}
              {d.error && <span className="block break-words text-down">{d.error_code ? `${d.error_code}: ` : ''}{d.error}{d.request_id ? ` (istek: ${d.request_id})` : ''}</span>}
              {!d.error && d.error_code && <span className="block text-down">{d.error_code}</span>}
            </>}
            trailing={<span className="flex items-center gap-1.5"><Status tone={st.tone} label={st.label} />{pending && <IconButton icon={I.refresh} label="Durumu sorgula" size={30} onClick={() => refresh.mutate(String(d.id))} />}</span>} />
        );
      })}
    </Group>
  );
}

export { SettingRow };
