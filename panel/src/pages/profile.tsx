import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { del, get, patch, post, ApiError } from '../lib/api';
import { passwordHint, useSession, useTheme, type ThemeMode } from '../lib/session';
import { ago, fmtDateTime } from '../lib/format';
import { Badge, Button, Field, Group, PageHeader, Row, Segmented, SettingRow, Skeleton, TextInput, copyText, cn } from '../ui/core';
import { Icon, I } from '../ui/icons';
import { Sheet, useConfirm } from '../ui/sheet';
import { useForm } from '../ui/savebar';
import { ImageField } from '../ui/media';
import { browserName } from './users';

export default function Profile() {
  const { state, refresh } = useSession();
  const me = useQuery({ queryKey: ['me'], queryFn: () => get('/api/me') });
  const s = state?.session;
  const forced = s?.mustChangePassword ? 'password' : s?.mfaSetupRequired ? '2fa' : null;
  return (
    <>
      <PageHeader title="Profilim" subtitle={me.data ? `${me.data.email} · ${me.data.role}` : undefined} />
      {forced && (
        <div className="mb-6 flex gap-3 rounded-[var(--radius-group)] bg-accent-soft p-4">
          <Icon icon={forced === 'password' ? I.key : I.shieldKey} size={22} className="shrink-0 text-accent-text" />
          <div className="text-[14.5px]"><div className="font-semibold">{forced === 'password' ? 'Devam etmek için yeni bir şifre belirleyin' : 'Devam etmek için iki adımlı doğrulamayı açın'}</div><div className="mt-0.5 text-ink-2">{forced === 'password' ? 'Hesabınız geçici şifreyle açıldı. Yalnızca sizin bildiğiniz bir şifre belirleyin.' : 'Yönetici, tüm kullanıcılar için iki adımlı doğrulamayı zorunlu tuttu.'}</div></div>
        </div>
      )}
      {!me.data ? <Skeleton className="h-72" /> : (
        <div className="flex flex-col gap-7">
          {!forced && <ProfileForm me={me.data} onSaved={() => { void me.refetch(); void refresh(); }} />}
          {forced !== '2fa' && <PasswordCard forced={forced === 'password'} onDone={() => { void refresh(); void me.refetch(); }} />}
          {forced !== 'password' && <TwoFactor me={me.data} onChange={() => { void refresh(); void me.refetch(); }} />}
          {!forced && <Appearance />}
          {!forced && <Sessions />}
        </div>
      )}
    </>
  );
}

function ProfileForm({ me, onSaved }: { me: any; onSaved: () => void }) {
  const f = useForm({ name: me.name, phone: me.phone ?? '', avatar_url: me.avatar_url ?? '' }, async (v) => { await patch('/api/me', { name: v.name, phone: v.phone || null, avatar_url: v.avatar_url || '' }); onSaved(); }, { label: 'Profil bilgileri' });
  return (
    <Group title="Bilgilerim">
      <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start">
        <ImageField value={f.values.avatar_url || null} onChange={(v) => f.setField('avatar_url', v ?? '')} name={f.values.name} />
        <div className="grid flex-1 grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Ad soyad" error={f.error('name')}><TextInput value={f.values.name} onChange={(e) => f.setField('name', e.target.value)} /></Field>
          <Field label="Telefon" optional><TextInput type="tel" value={f.values.phone} onChange={(e) => f.setField('phone', e.target.value)} /></Field>
          <Field label="E-posta" hint="E-posta adresinizi bir yönetici değiştirebilir." className="sm:col-span-2"><TextInput value={me.email} disabled /></Field>
        </div>
      </div>
    </Group>
  );
}

function PasswordCard({ forced, onDone }: { forced: boolean; onDone: () => void }) {
  const { state } = useSession();
  const [f, setF] = useState({ current: '', password: '', confirm: '' });
  const [err, setErr] = useState<Record<string, string>>({});
  const run = useMutation({
    mutationFn: () => post('/api/me/password', { current: f.current, password: f.password }),
    onSuccess: () => { toast.success('Şifreniz değiştirildi. Diğer cihazlardaki oturumlar kapatıldı.'); setF({ current: '', password: '', confirm: '' }); setErr({}); onDone(); },
    onError: (e: ApiError) => { setErr(e.code === 'BAD_PASSWORD' ? { current: e.message } : e.fields ?? {}); if (!e.fields && e.code !== 'BAD_PASSWORD') toast.error(e.message); },
  });
  const mismatch = f.confirm.length > 0 && f.confirm !== f.password;
  return (
    <Group title="Şifre" footer={`${passwordHint(state?.policy?.passwordMinLength)} Bir parola yöneticisi kullanmanızı öneririz.`}>
      <form className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-3" onSubmit={(e) => { e.preventDefault(); run.mutate(); }}>
        <input type="text" autoComplete="username" className="hidden" readOnly value="" />
        <Field label={forced ? 'Geçici şifre' : 'Mevcut şifre'} error={err.current}><TextInput type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Field>
        <Field label="Yeni şifre" error={err.password}><TextInput type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <Field label="Yeni şifre (tekrar)" error={mismatch ? 'Şifreler eşleşmiyor' : undefined}><TextInput type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} /></Field>
        <div className="flex justify-end sm:col-span-3"><Button type="submit" loading={run.isPending} disabled={!f.current || f.password.length < 8 || f.password !== f.confirm}>Şifreyi değiştir</Button></div>
      </form>
    </Group>
  );
}

function TwoFactor({ me, onChange }: { me: any; onChange: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string; qr: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [disabling, setDisabling] = useState(false);
  const [regen, setRegen] = useState(false);
  const start = useMutation({ mutationFn: () => post('/api/me/2fa/setup'), onSuccess: setSetup, onError: (e: ApiError) => toast.error(e.message) });
  return (
    <Group title="İki adımlı doğrulama" footer="Girişte şifrenize ek olarak telefonunuzdaki doğrulayıcı uygulamanın ürettiği 6 haneli kod istenir.">
      <Row leading={<span className={cn('flex h-10 w-10 items-center justify-center rounded-full', me.totp_enabled ? 'bg-up-soft text-up' : 'bg-warn-soft text-warn')}><Icon icon={I.shieldKey} size={20} /></span>}
        title={me.totp_enabled ? 'Açık' : 'Kapalı'} subtitle={me.totp_enabled ? `${me.recovery_left} kurtarma kodu kaldı` : 'Hesabınızı korumak için açmanızı öneririz'}
        trailing={me.totp_enabled ? <Button size="sm" variant="secondary" onClick={() => setDisabling(true)}>Kapat</Button> : <Button size="sm" loading={start.isPending} onClick={() => start.mutate()}>Aç</Button>} />
      {me.totp_enabled && <Row title="Yeni kurtarma kodları oluştur" subtitle="Eski kodlar geçersiz olur" leading={<Icon icon={I.refresh} />} onClick={() => setRegen(true)} />}
      <SetupSheet data={setup} onClose={() => setSetup(null)} onEnabled={(c) => { setSetup(null); setCodes(c); onChange(); }} />
      <CodeSheet open={regen} title="Kurtarma kodlarını yenile" text="Doğrulayıcı uygulamanızdaki güncel kodu girin." onClose={() => setRegen(false)} submit={async (code) => { const r = await post<{ recoveryCodes: string[] }>('/api/me/2fa/recovery', { code }); setRegen(false); setCodes(r.recoveryCodes); onChange(); }} />
      <DisableSheet open={disabling} onClose={() => setDisabling(false)} onDone={() => { setDisabling(false); toast.success('İki adımlı doğrulama kapatıldı'); onChange(); }} />
      <RecoveryCodes codes={codes} onClose={() => setCodes(null)} />
    </Group>
  );
}

function SetupSheet({ data, onClose, onEnabled }: { data: { secret: string; uri: string; qr: string } | null; onClose: () => void; onEnabled: (codes: string[]) => void }) {
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const run = useMutation({ mutationFn: () => post<{ recoveryCodes: string[] }>('/api/me/2fa/enable', { code }), onSuccess: (r) => { setCode(''); onEnabled(r.recoveryCodes); }, onError: (e: ApiError) => setErr(e.message) });
  return (
    <Sheet open={!!data} onOpenChange={(v) => !v && onClose()} title="İki adımlı doğrulamayı aç" size="sm"
      footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button loading={run.isPending} disabled={code.length !== 6} onClick={() => run.mutate()}>Doğrula ve aç</Button></>}>
      {data && (
        <div className="flex flex-col gap-5">
          <ol className="flex flex-col gap-1.5 text-[14px] text-ink-2"><li><b className="text-ink">1.</b> Google Authenticator, Microsoft Authenticator veya 1Password'ü açın.</li><li><b className="text-ink">2.</b> QR kodunu okutun ya da anahtarı elle girin.</li><li><b className="text-ink">3.</b> Uygulamanın gösterdiği 6 haneli kodu yazın.</li></ol>
          <div className="flex justify-center"><img src={data.qr} alt="Doğrulayıcı QR kodu" className="h-52 w-52 rounded-2xl bg-white p-2" /></div>
          <button type="button" onClick={() => copyText(data.secret, 'Anahtar kopyalandı')} className="rounded-xl bg-surface-2 px-3 py-2.5 text-center font-mono text-[13.5px] tracking-wider break-all">{data.secret.replace(/(.{4})/g, '$1 ').trim()}</button>
          <a href={data.uri} className="text-center text-[13.5px] font-semibold text-accent-text sm:hidden">Bu telefondaki uygulamada aç</a>
          <Field label="Doğrulama kodu" error={err}><TextInput value={code} onChange={(e) => { setErr(null); setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); }} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" className="text-center text-[22px] tracking-[0.4em]" autoFocus onKeyDown={(e) => { if (e.key === 'Enter' && code.length === 6) run.mutate(); }} /></Field>
        </div>
      )}
    </Sheet>
  );
}

function CodeSheet({ open, title, text, onClose, submit }: { open: boolean; title: string; text: string; onClose: () => void; submit: (code: string) => Promise<void> }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => { setBusy(true); setErr(null); try { await submit(code); setCode(''); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title={title} description={text} size="sm" footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button loading={busy} disabled={code.length !== 6} onClick={go}>Devam</Button></>}>
      <Field error={err}><TextInput value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" className="text-center text-[22px] tracking-[0.4em]" autoFocus /></Field>
    </Sheet>
  );
}

function DisableSheet({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ password: '', code: '' });
  const [err, setErr] = useState<string | null>(null);
  const run = useMutation({ mutationFn: () => post('/api/me/2fa/disable', f), onSuccess: () => { setF({ password: '', code: '' }); onDone(); }, onError: (e: ApiError) => setErr(e.message) });
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title="İki adımlı doğrulamayı kapat" description="Hesabınız yalnızca şifreyle korunur hale gelir." size="sm"
      footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button variant="danger" loading={run.isPending} disabled={!f.password || f.code.length < 6} onClick={() => run.mutate()}>Kapat</Button></>}>
      <div className="flex flex-col gap-4">
        <Field label="Şifreniz"><TextInput type="password" autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <Field label="Doğrulama kodu" hint="Uygulamadaki 6 haneli kod veya bir kurtarma kodu" error={err}><TextInput value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.trim().slice(0, 20) })} autoComplete="one-time-code" /></Field>
      </div>
    </Sheet>
  );
}

function RecoveryCodes({ codes, onClose }: { codes: string[] | null; onClose: () => void }) {
  const [saved, setSaved] = useState(false);
  const text = codes?.join('\n') ?? '';
  const download = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([`Kurtarma kodları\n${new Date().toLocaleString('tr-TR')}\n\n${text}\n`], { type: 'text/plain' })); a.download = 'kurtarma-kodlari.txt'; a.click(); setSaved(true); };
  return (
    <Sheet open={!!codes} onOpenChange={() => undefined} dismissable={false} title="Kurtarma kodlarınız" description="Telefonunuza erişemezseniz bu kodlardan biriyle giriş yapabilirsiniz. Her kod bir kez kullanılır ve bir daha gösterilmez." size="sm"
      footer={<Button full disabled={!saved} onClick={() => { setSaved(false); onClose(); }}>Kaydettim, kapat</Button>}>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-2 rounded-2xl bg-surface-2 p-4">{codes?.map((c) => <span key={c} className="text-center font-mono text-[15px] tracking-wider">{c}</span>)}</div>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" icon={I.copy} onClick={async () => { await copyText(text, 'Kodlar kopyalandı'); setSaved(true); }}>Kopyala</Button>
          <Button variant="secondary" icon={I.download} onClick={download}>İndir</Button>
        </div>
      </div>
    </Sheet>
  );
}

function Appearance() {
  const [mode, setMode] = useTheme();
  return (
    <Group title="Görünüm">
      <SettingRow title="Tema" description="Sistem: cihazınızın ayarını izler.">
        <Segmented value={mode} onChange={(v: ThemeMode) => setMode(v)} options={[{ value: 'light', label: 'Açık', icon: I.sun }, { value: 'dark', label: 'Koyu', icon: I.moon }, { value: 'system', label: 'Sistem', icon: I.computer }]} />
      </SettingRow>
    </Group>
  );
}

function Sessions() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const q = useQuery({ queryKey: ['my-sessions'], queryFn: () => get<any[]>('/api/me/sessions') });
  const one = useMutation({ mutationFn: (id: string) => del(`/api/me/sessions/${id}`), onSuccess: () => { toast.success('Oturum kapatıldı'); void qc.invalidateQueries({ queryKey: ['my-sessions'] }); } });
  const all = useMutation({ mutationFn: () => del('/api/me/sessions'), onSuccess: (r: any) => { toast.success(`${r.count} oturum kapatıldı`); void qc.invalidateQueries({ queryKey: ['my-sessions'] }); } });
  const others = (q.data ?? []).filter((s) => !s.current).length;
  return (
    <Group title="Açık oturumlar" action={others > 0 && <Button size="sm" variant="ghost" onClick={async () => { if (await confirm({ title: 'Diğer tüm oturumlar kapatılsın mı?', message: 'Bu cihaz dışındaki tüm cihazlardan çıkış yapılır.', confirmText: 'Kapat' })) all.mutate(); }}>Diğerlerini kapat</Button>}>
      {!q.data ? <div className="p-4"><Skeleton className="h-12" /></div> : q.data.map((s) => (
        <Row key={s.id} leading={<span className="flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-ink-2"><Icon icon={/iPhone|Android/.test(s.user_agent ?? '') ? I.phone : I.computer} size={19} /></span>}
          title={<span className="flex items-center gap-2">{browserName(s.user_agent)}{s.current && <Badge tone="good">Bu cihaz</Badge>}</span>}
          subtitle={<><span className="font-mono">{s.ip}</span> · {s.current ? 'şu an' : ago(s.last_seen_at)} · açılış {fmtDateTime(s.created_at)}</>}
          trailing={!s.current && <Button size="sm" variant="plain" onClick={() => one.mutate(s.id)}>Kapat</Button>} />
      ))}
    </Group>
  );
}
