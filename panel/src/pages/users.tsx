import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { del, get, patch, post, ApiError } from '../lib/api';
import { useCan, useSession } from '../lib/session';
import { ago, fmtDateTime, hashColor, initials } from '../lib/format';
import { Badge, Button, Empty, Field, Group, Menu, PageHeader, Row, Segmented, Select, SkeletonList, Status, TextArea, TextInput, cn } from '../ui/core';
import { Icon, I } from '../ui/icons';
import { Sheet, SecretReveal, useConfirm } from '../ui/sheet';

function Avatar({ name, url, size = 40 }: { name: string; url?: string | null; size?: number }) {
  if (url) return <img src={url} alt="" className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  return <span className="flex shrink-0 items-center justify-center rounded-full font-bold text-white" style={{ width: size, height: size, background: hashColor(name), fontSize: size * 0.36 }}>{initials(name)}</span>;
}

function useRoles() { return useQuery({ queryKey: ['roles'], queryFn: () => get<any[]>('/api/roles') }); }

export default function Users() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'users';
  const can = useCan();
  const [creating, setCreating] = useState(false);
  const [roleSheet, setRoleSheet] = useState<any>(null);
  return (
    <>
      <PageHeader title="Kullanıcılar" subtitle="Panele erişebilen kişiler ve yetkileri."
        actions={tab === 'users' ? can('users.edit') && <Button icon={I.userAdd} onClick={() => setCreating(true)}>Kullanıcı ekle</Button> : can('roles.edit') && <Button icon={I.add} onClick={() => setRoleSheet({})}>Rol ekle</Button>} />
      <div className="mb-6"><Segmented tabs value={tab} onChange={(v) => setParams({ tab: v }, { replace: true })} options={[{ value: 'users', label: 'Kullanıcılar' }, { value: 'roles', label: 'Roller ve yetkiler' }]} /></div>
      {tab === 'users' ? <UserList /> : <RoleList onEdit={setRoleSheet} />}
      <NewUserSheet open={creating} onClose={() => setCreating(false)} />
      {roleSheet && <RoleSheet role={roleSheet.id ? roleSheet : null} onClose={() => setRoleSheet(null)} />}
    </>
  );
}

function UserList() {
  const q = useQuery({ queryKey: ['users'], queryFn: () => get<any[]>('/api/users') });
  const [open, setOpen] = useState<string | null>(null);
  const { state } = useSession();
  if (q.isLoading) return <SkeletonList rows={4} />;
  return (
    <>
      <Group>
        {(q.data ?? []).map((u) => {
          const locked = u.locked_until && new Date(u.locked_until) > new Date();
          return (
            <Row key={u.id} onClick={() => setOpen(u.id)} chevron leading={<Avatar name={u.name} url={u.avatar_url} />}
              title={<span className="flex flex-wrap items-center gap-2">{u.name}{u.id === state?.session?.user.id && <Badge tone="info">Siz</Badge>}{u.status === 'disabled' && <Badge tone="muted">Devre dışı</Badge>}{locked && <Badge tone="bad">Kilitli</Badge>}</span>}
              subtitle={<>{u.email} · {u.role_name}{u.last_login_at ? ` · son giriş ${ago(u.last_login_at)}` : ' · hiç giriş yapmadı'}</>}
              trailing={<span className="hidden items-center gap-1.5 sm:flex">{u.totp_enabled ? <Badge tone="good" icon={I.shieldKey}>2FA</Badge> : <Badge tone="warn">2FA yok</Badge>}</span>} />
          );
        })}
      </Group>
      {open && <UserSheet id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function NewUserSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const roles = useRoles();
  const [f, setF] = useState({ email: '', name: '', phone: '', roleId: '', mode: 'temp' as 'temp' | 'invite' | 'manual', password: '' });
  const [temp, setTemp] = useState<string | null>(null);
  useEffect(() => { if (open) setF({ email: '', name: '', phone: '', roleId: roles.data?.find((r) => r.name === 'Editör')?.id ?? roles.data?.[roles.data.length - 1]?.id ?? '', mode: 'temp', password: '' }); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const create = useMutation({
    mutationFn: () => post('/api/users', { email: f.email, name: f.name, phone: f.phone || null, roleId: f.roleId, password: f.mode === 'manual' ? f.password : undefined, sendInvite: f.mode === 'invite' }),
    onSuccess: (r: any) => {
      void qc.invalidateQueries({ queryKey: ['users'] });
      if (f.mode === 'invite') toast[r.inviteSent ? 'success' : 'error'](r.inviteSent ? `${f.email} adresine davet gönderildi` : 'Kullanıcı oluşturuldu ama e-posta gönderilemedi. Şifre sıfırlamadan geçici şifre verebilirsiniz.');
      else toast.success('Kullanıcı oluşturuldu');
      if (r.temporaryPassword && f.mode === 'temp') { setTemp(r.temporaryPassword); return; }
      onClose();
    },
    onError: (e: ApiError) => { if (e.code !== 'SUDO_CANCELLED') toast.error(e.message); },
  });
  return (
    <>
      <Sheet open={open && !temp} onOpenChange={(v) => !v && onClose()} title="Kullanıcı ekle" size="sm"
        footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button loading={create.isPending} disabled={!f.email || f.name.length < 2 || !f.roleId || (f.mode === 'manual' && f.password.length < 8)} onClick={() => create.mutate()}>Ekle</Button></>}>
        <div className="flex flex-col gap-4">
          <Field label="Ad soyad"><TextInput value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
          <Field label="E-posta"><TextInput type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Telefon" optional><TextInput type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Rol"><Select value={f.roleId} onChange={(v) => setF({ ...f, roleId: v })} options={(roles.data ?? []).map((r) => ({ value: r.id, label: r.name, hint: r.description }))} /></Field>
          <Field label="İlk giriş" hint={f.mode === 'temp' ? 'Geçici şifre üretilir; kullanıcı ilk girişte değiştirir.' : f.mode === 'invite' ? 'Şifre belirleme bağlantısı e-postayla gönderilir (İletişim ayarları gerekli).' : 'Şifreyi siz belirlersiniz.'}>
            <Segmented value={f.mode} onChange={(v) => setF({ ...f, mode: v })} options={[{ value: 'temp', label: 'Geçici şifre' }, { value: 'invite', label: 'E-posta daveti' }, { value: 'manual', label: 'Ben belirleyeyim' }]} />
          </Field>
          {f.mode === 'manual' && <Field label="Şifre"><TextInput type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" /></Field>}
        </div>
      </Sheet>
      <SecretReveal open={!!temp} title="Geçici şifre" secret={temp} onClose={() => { setTemp(null); onClose(); }} note="Bu şifreyi kullanıcıya güvenli bir kanaldan iletin. İlk girişte yeni şifre belirlemesi istenir." />
    </>
  );
}

function UserSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const can = useCan();
  const confirm = useConfirm();
  const roles = useRoles();
  const { state } = useSession();
  const q = useQuery({ queryKey: ['user', id], queryFn: () => get(`/api/users/${id}`) });
  const u = q.data;
  const [f, setF] = useState<any>(null);
  const [temp, setTemp] = useState<string | null>(null);
  useEffect(() => { if (u) setF({ name: u.name, email: u.email, phone: u.phone ?? '', roleId: u.role_id, status: u.status }); }, [u]);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['users'] }); void qc.invalidateQueries({ queryKey: ['user', id] }); };
  const onErr = (e: ApiError) => { if (e.code !== 'SUDO_CANCELLED') toast.error(e.message); };
  const save = useMutation({ mutationFn: () => patch(`/api/users/${id}`, { name: f.name, email: f.email, phone: f.phone || null, ...(f.roleId !== u.role_id ? { roleId: f.roleId } : {}), ...(f.status !== u.status ? { status: f.status } : {}) }), onSuccess: () => { toast.success('Kullanıcı güncellendi'); refresh(); }, onError: onErr });
  const action = useMutation({
    mutationFn: async (a: 'link' | 'temp' | '2fa' | 'sessions' | 'unlock' | 'delete') => {
      if (a === 'link' || a === 'temp') return post(`/api/users/${id}/reset-password`, { mode: a });
      if (a === '2fa') return post(`/api/users/${id}/reset-2fa`);
      if (a === 'sessions') return post(`/api/users/${id}/revoke-sessions`);
      if (a === 'unlock') return patch(`/api/users/${id}`, { unlock: true });
      return del(`/api/users/${id}`);
    },
    onSuccess: (r: any, a) => {
      if (a === 'delete') { toast.success('Kullanıcı silindi'); refresh(); onClose(); return; }
      if (a === 'temp' && r.temporaryPassword) setTemp(r.temporaryPassword);
      toast.success({ link: 'Sıfırlama bağlantısı gönderildi', temp: 'Geçici şifre oluşturuldu', '2fa': 'İki adımlı doğrulama sıfırlandı', sessions: `${r.count ?? 0} oturum kapatıldı`, unlock: 'Hesap kilidi açıldı' }[a]);
      refresh();
    },
    onError: onErr,
  });
  const self = id === state?.session?.user.id;
  const dirty = f && u && (f.name !== u.name || f.email !== u.email || (f.phone || '') !== (u.phone ?? '') || f.roleId !== u.role_id || f.status !== u.status);
  const locked = u?.locked_until && new Date(u.locked_until) > new Date();
  const ed = can('users.edit');
  return (
    <>
      <Sheet open={!temp} onOpenChange={(v) => !v && onClose()} title={u?.name ?? 'Kullanıcı'} description={u?.email} size="md"
        footer={ed && <><Button variant="secondary" onClick={onClose}>Kapat</Button><Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>Kaydet</Button></>}>
        {!u || !f ? <SkeletonList rows={4} /> : (
          <div className="flex flex-col gap-6">
            <div className="flex items-center gap-3">
              <Avatar name={u.name} url={u.avatar_url} size={56} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap gap-1.5">{u.totp_enabled ? <Badge tone="good" icon={I.shieldKey}>2 adımlı doğrulama açık</Badge> : <Badge tone="warn">2 adımlı doğrulama kapalı</Badge>}{locked && <Badge tone="bad">Kilitli</Badge>}{u.must_change_password && <Badge tone="info">Şifre değiştirmeli</Badge>}</div>
                <div className="mt-1 text-[12.5px] text-ink-3">Kayıt {fmtDateTime(u.created_at)}{u.last_login_at && ` · son giriş ${ago(u.last_login_at)} (${u.last_login_ip})`}</div>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Ad soyad"><TextInput value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} disabled={!ed} /></Field>
              <Field label="E-posta"><TextInput value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} disabled={!ed} /></Field>
              <Field label="Telefon" optional><TextInput value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} disabled={!ed} /></Field>
              <Field label="Rol"><Select value={f.roleId} onChange={(v) => setF({ ...f, roleId: v })} options={(roles.data ?? []).map((r) => ({ value: r.id, label: r.name }))} disabled={!ed || self} /></Field>
            </div>
            {!self && ed && <Field label="Durum"><Segmented value={f.status} onChange={(v) => setF({ ...f, status: v })} options={[{ value: 'active', label: 'Aktif' }, { value: 'disabled', label: 'Devre dışı' }]} /></Field>}
            {ed && (
              <Group title="Güvenlik işlemleri">
                <Row title="Şifre sıfırlama bağlantısı gönder" subtitle="Kullanıcıya e-postayla 30 dakika geçerli bağlantı gider" leading={<Icon icon={I.mail} />} onClick={() => action.mutate('link')} />
                <Row title="Geçici şifre ver" subtitle="Tüm oturumları kapanır; ilk girişte şifre değiştirir" leading={<Icon icon={I.key} />} onClick={async () => { if (await confirm({ title: 'Geçici şifre oluşturulsun mu?', message: 'Kullanıcının mevcut şifresi geçersiz olur ve tüm oturumları kapanır.', confirmText: 'Oluştur' })) action.mutate('temp'); }} />
                {u.totp_enabled && <Row title="İki adımlı doğrulamayı sıfırla" subtitle="Telefonunu kaybeden kullanıcı için" leading={<Icon icon={I.shieldKey} />} onClick={async () => { if (await confirm({ title: '2 adımlı doğrulama sıfırlansın mı?', message: 'Kullanıcı bir sonraki girişte yeniden kurmak zorunda kalabilir (ayarlarda zorunluysa).', confirmText: 'Sıfırla', danger: true })) action.mutate('2fa'); }} />}
                {locked && <Row title="Hesap kilidini aç" leading={<Icon icon={I.lock} />} onClick={() => action.mutate('unlock')} />}
                <Row title="Tüm oturumları kapat" subtitle={`${u.sessions.length} açık oturum`} leading={<Icon icon={I.logout} />} onClick={() => action.mutate('sessions')} />
                {!self && <Row title="Kullanıcıyı sil" danger leading={<Icon icon={I.trash} />} onClick={async () => { if (await confirm({ title: `${u.name} silinsin mi?`, message: 'Kullanıcı panele bir daha giremez. Denetim kayıtları korunur.', confirmText: 'Sil', danger: true, typeToConfirm: u.email })) action.mutate('delete'); }} />}
              </Group>
            )}
            {!!u.sessions.length && (
              <Group title="Açık oturumlar">
                {u.sessions.map((s: any) => <Row key={s.id} title={<span className="font-mono">{s.ip}</span>} subtitle={`${browserName(s.user_agent)} · ${ago(s.last_seen_at)}`} />)}
              </Group>
            )}
            {!!u.activity.length && (
              <Group title="Son işlemleri">
                {u.activity.slice(0, 12).map((a: any, i: number) => <Row key={i} title={<span className="font-mono text-[13px]">{a.action}</span>} subtitle={`${fmtDateTime(a.ts)}${a.target_name ? ` · ${a.target_name}` : ''}`} />)}
              </Group>
            )}
          </div>
        )}
      </Sheet>
      <SecretReveal open={!!temp} title="Geçici şifre" secret={temp} onClose={() => setTemp(null)} note="Kullanıcıya güvenli bir kanaldan iletin. İlk girişte yeni şifre belirlemesi istenir." />
    </>
  );
}

export function browserName(ua?: string | null) {
  if (!ua) return 'Bilinmeyen cihaz';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|node|python/i.test(ua) ? 'Betik' : 'Tarayıcı';
  return os ? `${br}, ${os}` : br;
}

function RoleList({ onEdit }: { onEdit: (r: any) => void }) {
  const q = useRoles();
  const can = useCan();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/roles/${id}`), onSuccess: () => { toast.success('Rol silindi'); void qc.invalidateQueries({ queryKey: ['roles'] }); }, onError: (e: ApiError) => e.code !== 'SUDO_CANCELLED' && toast.error(e.message) });
  if (q.isLoading) return <SkeletonList rows={3} />;
  return (
    <Group footer="Süper Yönetici her şeye erişir ve değiştirilemez. Diğer rollerin yetkilerini istediğiniz gibi ayarlayabilirsiniz.">
      {(q.data ?? []).map((r) => (
        <div key={r.id} className="flex items-center gap-3 px-4 py-3">
          <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-full', r.permissions.includes('*') ? 'bg-accent-soft text-accent-text' : 'bg-surface-2 text-ink-2')}><Icon icon={r.permissions.includes('*') ? I.shieldKey : I.userLock} size={19} /></span>
          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => onEdit(r)}>
            <div className="flex items-center gap-2 text-[15px] font-semibold">{r.name}{r.is_system && <Badge>Sistem</Badge>}</div>
            <div className="truncate text-[12.5px] text-ink-2">{r.description || (r.permissions.includes('*') ? 'Tüm yetkiler' : `${r.permissions.length} yetki`)} · {r.users} kullanıcı</div>
          </button>
          {can('roles.edit') && !r.permissions.includes('*') && <Menu items={[{ label: 'Düzenle', icon: I.edit, onSelect: () => onEdit(r) }, ...(!r.is_system ? ['sep' as const, { label: 'Sil', icon: I.trash, danger: true, onSelect: async () => { if (await confirm({ title: `${r.name} rolü silinsin mi?`, confirmText: 'Sil', danger: true })) remove.mutate(r.id); } }] : [])]} />}
        </div>
      ))}
    </Group>
  );
}

function RoleSheet({ role, onClose }: { role: any | null; onClose: () => void }) {
  const qc = useQueryClient();
  const can = useCan();
  const perms = useQuery({ queryKey: ['permissions'], queryFn: () => get('/api/permissions'), staleTime: Infinity });
  const [f, setF] = useState({ name: role?.name ?? '', description: role?.description ?? '', permissions: (role?.permissions ?? ['dashboard.view']) as string[] });
  const full = f.permissions.includes('*');
  const readonly = full || !can('roles.edit');
  const save = useMutation({
    mutationFn: () => (role ? patch(`/api/roles/${role.id}`, f) : post('/api/roles', f)),
    onSuccess: () => { toast.success(role ? 'Rol güncellendi' : 'Rol oluşturuldu'); void qc.invalidateQueries({ queryKey: ['roles'] }); onClose(); },
    onError: (e: ApiError) => e.code !== 'SUDO_CANCELLED' && toast.error(e.message),
  });
  const has = (p: string) => full || f.permissions.includes(p);
  const toggle = (p: string) => {
    let next = has(p) ? f.permissions.filter((x) => x !== p) : [...f.permissions, p];
    // Düzenleme yetkisi görüntülemeyi gerektirir
    const [grp, act] = p.split('.');
    if (!has(p) && act !== 'view' && perms.data?.all.includes(`${grp}.view`) && !next.includes(`${grp}.view`)) next = [...next, `${grp}.view`];
    if (has(p) && act === 'view') next = next.filter((x) => !x.startsWith(`${grp}.`));
    setF({ ...f, permissions: next });
  };
  return (
    <Sheet open onOpenChange={(v) => !v && onClose()} title={role ? role.name : 'Yeni rol'} size="md"
      footer={!readonly && <><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button loading={save.isPending} disabled={f.name.length < 2} onClick={() => save.mutate()}>{role ? 'Kaydet' : 'Oluştur'}</Button></>}>
      <div className="flex flex-col gap-5">
        <Field label="Rol adı"><TextInput value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} disabled={readonly} /></Field>
        <Field label="Açıklama" optional><TextArea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} disabled={readonly} rows={2} /></Field>
        {full && <div className="rounded-2xl bg-accent-soft p-4 text-[14px]">Bu rol tüm yetkilere sahiptir ve değiştirilemez.</div>}
        <div className="flex flex-col gap-3">
          {(perms.data?.groups ?? []).map((g: any) => (
            <div key={g.id} className="rounded-2xl bg-surface-2 p-3.5">
              <div className="mb-2 text-[14px] font-bold">{g.label}</div>
              <div className="flex flex-wrap gap-2">
                {g.items.map((it: any) => (
                  <button key={it.id} type="button" disabled={readonly} onClick={() => toggle(it.id)} className={cn('flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13.5px] font-semibold transition-colors', has(it.id) ? 'bg-accent text-on-accent' : 'bg-surface text-ink-2', readonly && 'cursor-default')}>
                    {has(it.id) && <Icon icon={I.check} size={14} stroke={2.5} />}{it.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </Sheet>
  );
}

export { Status };
