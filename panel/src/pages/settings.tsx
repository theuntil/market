import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { get, patch, post, put, ApiError } from '../lib/api';
import { useCan, useSession } from '../lib/session';
import { Badge, Button, CopyField, Field, Group, Logo, NumberInput, PageHeader, Row, SecretInput, Segmented, Select, SettingRow, Skeleton, Switch, TagInput, TextArea, TextInput, cn } from '../ui/core';
import { Icon, I, type IconData } from '../ui/icons';
import { Sheet } from '../ui/sheet';
import { useForm, type FormApi } from '../ui/savebar';
import { LogoPair } from '../ui/media';
import { SortableList } from '../ui/sortable';
import { useProviders } from './symbols';

// ---- Yardımcılar ----------------------------------------------------------------------
type Secrets = Record<string, { set: boolean; hint: string }>;
const getIn = (o: any, path: string) => path.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
function setDeep(o: any, path: string, v: any): any {
  const [k, ...rest] = path.split('.');
  return { ...(o ?? {}), [k]: rest.length ? setDeep(o?.[k], rest.join('.'), v) : v };
}

const GROUP_LABEL: Record<string, string> = { general: 'Genel ayarlar', security: 'Panel güvenliği', data: 'Veri ayarları', api: 'API ayarları', storage: 'Depolama ayarları', comms: 'İletişim ayarları', backup: 'Yedekleme ayarları', logs: 'Log ayarları', protection: 'Akıllı koruma', ipApi: 'IP Management API' };

/** Bir ayar grubunu yükler ve ortak "kaydet" çubuğuna bağlar. Gizli alanlar boş bırakılırsa değişmez. */
function useSettingsGroup<T extends Record<string, any>>(group: string) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['settings', group], queryFn: () => get<{ value: T; secrets: Secrets }>(`/api/settings/${group}`) });
  const secrets = q.data?.secrets ?? {};
  const form = useForm<T>(q.data?.value, async (v) => {
    let body: any = structuredClone(v);
    for (const p of Object.keys(secrets)) if (!getIn(body, p)) body = setDeep(body, p, undefined);
    const r = await put<{ value: T; secrets: Secrets }>(`/api/settings/${group}`, body);
    qc.setQueryData(['settings', group], { value: r.value, secrets: r.secrets });
    if (group === 'general') void qc.invalidateQueries({ queryKey: ['auth-state'] });
  }, { label: GROUP_LABEL[group] });
  const setIn = (path: string, v: any) => { const top = path.split('.')[0]; form.set({ [top]: setDeep(form.values, path, v)[top] } as any); };
  return { q, f: form, secrets, setIn, val: (p: string) => getIn(form.values, p), ready: !!q.data };
}
type G = ReturnType<typeof useSettingsGroup<any>>;

function Num({ g, path, title, description, suffix, min, max, placeholder }: { g: G; path: string; title: ReactNode; description?: ReactNode; suffix?: string; min?: number; max?: number; placeholder?: string }) {
  return <SettingRow title={title} description={description} error={g.f.error(path)}><NumberInput value={g.val(path)} onChange={(v) => g.setIn(path, v ?? min ?? 0)} suffix={suffix} min={min} max={max} placeholder={placeholder} className="sm:w-40" /></SettingRow>;
}
function Bool({ g, path, title, description }: { g: G; path: string; title: ReactNode; description?: ReactNode }) {
  return <SettingRow title={title} description={description}><Switch checked={!!g.val(path)} onChange={(v) => g.setIn(path, v)} label={typeof title === 'string' ? title : undefined} /></SettingRow>;
}
function Txt({ g, path, title, description, placeholder, mono }: { g: G; path: string; title: ReactNode; description?: ReactNode; placeholder?: string; mono?: boolean }) {
  return <SettingRow title={title} description={description} error={g.f.error(path)} stack><TextInput value={g.val(path) ?? ''} onChange={(e) => g.setIn(path, e.target.value)} placeholder={placeholder} mono={mono} /></SettingRow>;
}
function Secret({ g, path, title, description, placeholder }: { g: G; path: string; title: ReactNode; description?: ReactNode; placeholder?: string }) {
  const s = g.secrets[path];
  return <SettingRow title={title} description={description} error={g.f.error(path)} stack><SecretInput value={g.val(path) ?? ''} onChange={(v) => g.setIn(path, v)} set={s?.set} hint={s?.hint} placeholder={placeholder} /></SettingRow>;
}
function Loading({ g, children }: { g: G; children: ReactNode }) {
  if (g.q.error) return <div className="rounded-2xl bg-down-soft p-4 text-[14px] text-down">{(g.q.error as Error).message}</div>;
  if (!g.ready) return <div className="flex flex-col gap-3"><Skeleton className="h-40" /><Skeleton className="h-28" /></div>;
  return <div className="flex flex-col gap-7">{children}</div>;
}

// ---- Bölümler ---------------------------------------------------------------------------
interface Section { id: string; label: string; desc: string; icon: IconData; render: () => ReactNode; perm?: string }
const SECTIONS: Section[] = [
  { id: 'genel', label: 'Genel', desc: 'Site adı, adresler ve logo', icon: I.settings, render: () => <General /> },
  { id: 'guvenlik', label: 'Panel güvenliği', desc: 'İki adımlı doğrulama, oturum ve şifre kuralları', icon: I.shieldKey, render: () => <SecuritySettings /> },
  { id: 'veri', label: 'Veri ve saklama', desc: 'Geçmiş veri, saklama süreleri, yedeğe geçiş', icon: I.database, render: () => <DataSettings /> },
  { id: 'siniflar', label: 'Varlık sınıfları', desc: 'Seans saatleri, saat dilimi, sınıf bazlı sağlayıcı sırası', icon: I.layers, render: () => <AssetClasses /> },
  { id: 'api', label: 'Dış API', desc: 'Varsayılan limitler ve dokümantasyon', icon: I.api, render: () => <ApiSettings /> },
  { id: 'depolama', label: 'Depolama', desc: 'Cloudflare R2: logolar, görseller, arşivler', icon: I.cloud, render: () => <StorageSettings /> },
  { id: 'iletisim', label: 'İletişim servisi', desc: 'E-posta, SMS, WhatsApp ve Telegram gönderimi', icon: I.message, render: () => <CommsSettings /> },
  { id: 'yedek', label: 'Yedekleme', desc: 'Günlük veritabanı yedeği', icon: I.archive, render: () => <BackupSettings /> },
  { id: 'loglar', label: 'Log saklama', desc: 'Olay ve denetim kayıtlarının süresi', icon: I.list, render: () => <LogSettings /> },
];

export default function Settings() {
  const [params, setParams] = useSearchParams();
  const id = params.get('bolum');
  const current = SECTIONS.find((s) => s.id === id);
  const pick = (s: string | null) => setParams(s ? { bolum: s } : {}, { replace: !!id && !!s });
  return (
    <>
      <div className={cn(current && 'hidden lg:block')}><PageHeader title="Ayarlar" subtitle="Tüm bağlantı bilgileri ve anahtarlar burada şifreli saklanır; sunucu dosyalarında tutulmaz." /></div>
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[280px_1fr]">
        <nav className={cn('lg:sticky lg:top-6 lg:self-start', current && 'hidden lg:block')}>
          <div className="overflow-hidden rounded-[var(--radius-group)] bg-surface divide-y divide-line">
            {SECTIONS.map((s) => (
              <button key={s.id} type="button" onClick={() => pick(s.id)} className={cn('flex w-full items-center gap-3 px-3.5 py-3 text-left transition-colors', current?.id === s.id ? 'bg-accent-soft' : 'hover:bg-surface-2')}>
                <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px]', current?.id === s.id ? 'bg-accent text-on-accent' : 'bg-surface-2 text-ink-2')}><Icon icon={s.icon} size={17} /></span>
                <span className="min-w-0 flex-1"><span className="block text-[14.5px] font-semibold">{s.label}</span><span className="block truncate text-[12px] text-ink-3 lg:hidden xl:block">{s.desc}</span></span>
                <Icon icon={I.right} size={16} className="text-ink-3 lg:hidden" />
              </button>
            ))}
          </div>
        </nav>
        <div className={cn('min-w-0', !current && 'hidden lg:block')}>
          {current ? (
            <>
              <div className="lg:hidden"><PageHeader back="/ayarlar" title={current.label} subtitle={current.desc} /></div>
              <div className="mb-6 hidden lg:block"><h2 className="text-[22px] font-extrabold tracking-[-0.015em]">{current.label}</h2><p className="mt-1 text-[14px] text-ink-2">{current.desc}</p></div>
              {current.render()}
            </>
          ) : (
            <div className="hidden h-full min-h-[280px] flex-col items-center justify-center gap-2 rounded-[var(--radius-group)] border-2 border-dashed border-line text-center lg:flex">
              <Icon icon={I.settings} size={28} className="text-ink-3" />
              <div className="text-[15px] font-semibold">Bir bölüm seçin</div>
              <div className="max-w-xs text-[13.5px] text-ink-2">Değişiklik yaptığınızda altta "Kaydet" çubuğu çıkar; kaydetmeden ayrılmanıza izin verilmez.</div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function General() {
  const g = useSettingsGroup('general');
  return (
    <Loading g={g}>
      <Group title="Kimlik">
        <Txt g={g} path="siteName" title="Panel adı" description="Tarayıcı sekmesinde, e-postalarda ve doğrulayıcı uygulamasında görünür." />
        <div className="px-4 py-3.5"><div className="mb-2.5 text-[15px] font-semibold">Logo</div><LogoPair name={g.val('siteName') ?? 'M'} light={g.val('logoLight') || null} dark={g.val('logoDark') || null} onChange={(l, d) => g.f.set({ logoLight: l ?? '', logoDark: d ?? '' })} /></div>
      </Group>
      <Group title="Adresler" footer="Şifre sıfırlama bağlantıları panel adresiyle, dokümantasyon ve örnek kodlar API adresiyle oluşturulur.">
        <Txt g={g} path="panelUrl" title="Panel adresi" placeholder="https://panel.alanadiniz.com" mono />
        <Txt g={g} path="apiUrl" title="API adresi" placeholder="https://api.alanadiniz.com" mono />
        <Txt g={g} path="supportEmail" title="Destek e-postası" placeholder="destek@alanadiniz.com" />
      </Group>
      <Group title="Bölge">
        <SettingRow title="Saat dilimi" description="Raporlar, günlük kota sıfırlaması ve yedek saati için."><Select value={g.val('timezone')} onChange={(v) => g.setIn('timezone', v)} className="sm:w-60" options={['Europe/Istanbul', 'UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'Asia/Dubai'].map((z) => ({ value: z, label: z }))} /></SettingRow>
      </Group>
    </Loading>
  );
}

function SecuritySettings() {
  const g = useSettingsGroup('security');
  const { state } = useSession();
  return (
    <Loading g={g}>
      <Group title="Giriş" footer="Zorunlu yapılırsa 2 adımlı doğrulaması olmayan kullanıcılar giriş yaptıktan sonra kurulum ekranına yönlendirilir.">
        <Bool g={g} path="require2fa" title="İki adımlı doğrulama zorunlu" description="Google Authenticator, 1Password, Authy vb." />
        <Num g={g} path="loginMaxAttempts" title="Hatalı giriş sınırı" description="Bu sayıya ulaşınca hesap geçici olarak kilitlenir" min={3} max={20} />
        <Num g={g} path="lockMinutes" title="Kilit süresi" suffix="dk" min={1} max={1440} />
        <Num g={g} path="passwordMinLength" title="En kısa şifre" suffix="karakter" min={8} max={64} />
        <Bool g={g} path="newIpLoginAlert" title="Yeni IP'den girişte uyar" description="Bildirim kurallarında 'Panele yeni IP'den giriş' kuralı varsa gönderilir" />
      </Group>
      <Group title="Oturum">
        <Num g={g} path="sessionHours" title="Oturum süresi" description="Bu süre sonunda yeniden giriş gerekir" suffix="saat" min={1} max={720} />
        <Num g={g} path="idleMinutes" title="Hareketsizlik süresi" description="Bu süre işlem yapılmazsa oturum kapanır" suffix="dk" min={5} max={10080} />
      </Group>
      <Group title="Panel erişimi" footer={<>Liste boşsa panele her IP'den girilebilir. Doluysa yalnızca bu adreslerden girilebilir. Şu anki IP adresiniz: <span className="font-mono font-semibold">{state?.ip ?? '—'}</span> — kendinizi dışarıda bırakmamak için listeye ekleyin.</>}>
        <div className="p-4"><TagInput value={g.val('adminIpAllowlist') ?? []} onChange={(v) => g.setIn('adminIpAllowlist', v)} placeholder="IP veya CIDR, ör. 203.0.113.10" /></div>
      </Group>
    </Loading>
  );
}

function DataSettings() {
  const g = useSettingsGroup('data');
  return (
    <Loading g={g}>
      <Group title="Kaynaklar arası geçiş" footer="Öncelikli kaynak veri göndermezse paritenin 'bayat sayılma süresi' sonunda sıradaki kaynağa geçilir. Öncelikli kaynak toparlanınca burada belirtilen süre boyunca sorunsuz çalışırsa geri dönülür.">
        <Num g={g} path="failover.switchBackSeconds" title="Geri dönüş bekleme süresi" suffix="sn" min={5} max={86400} />
        <Num g={g} path="failover.spikePercent" title="Şüpheli sıçrama eşiği" description="Bir fiyat diğer kaynaklardan bu orandan fazla saparsa yayınlanmaz" suffix="%" min={1} max={1000} />
        <Bool g={g} path="gapRepair" title="Boşlukları otomatik onar" description="Kesintiden sonra eksik kalan mumlar geçmişten tamamlanır" />
        <Bool g={g} path="autoAttachSources" title="Yeni kaynakları otomatik bağla" description="Bir sağlayıcı eklenince veya açılınca, listesinde karşılığı olan mevcut paritelere kaynak olarak eklenir" />
      </Group>
      <Group title="Geçmiş veri arşivi" footer="Geçmiş koruyucu tüm pariteleri iki dakikada bir tarar: hedef derinliğe ulaşmamış ya da kesinti nedeniyle eksik kalan geçmişi kaynaklardan indirir. Sağlayıcının verebildiği kadar geriye gidilir; kapalı piyasada da son veriler grafiklerde ve API'de görünür.">
        <Bool g={g} path="backfill.keeper" title="Geçmiş koruyucu" description="Eksik geçmişi ve boşlukları kendiliğinden tamamlar (önerilir)" />
        <Bool g={g} path="backfill.reconcile" title="Gün sonu mutabakatı" description="Piyasa kapandıktan sonra son 7 günün günlük mumlarını kaynaktan doğrular" />
        <Bool g={g} path="backfill.auto" title="Yeni paritelerde geçmişi hemen doldur" />
        <Num g={g} path="backfill.years1d" title="Günlük mumlar" suffix="yıl" min={0} max={100} />
        <Num g={g} path="backfill.days1h" title="Saatlik mumlar" suffix="gün" min={0} max={36500} />
        <Num g={g} path="backfill.days1m" title="Dakikalık mumlar" suffix="gün" min={0} max={3650} />
      </Group>
      <Group title="Saklama süreleri" footer="0 = süresiz. Daha kısa çözünürlükler daha büyük yer kaplar; dakikalık mumlar için 1-2 yıl önerilir. Saatlik ve günlük mumlar küçüktür.">
        <Num g={g} path="retention1mDays" title="Dakikalık mumlar" suffix="gün" min={0} />
        <Num g={g} path="retention1hDays" title="Saatlik mumlar" suffix="gün" min={0} />
        <Num g={g} path="retention1dDays" title="Günlük mumlar" suffix="gün" min={0} />
      </Group>
      <Group title="Ham fiyat kayıtları" footer="Her fiyat değişimini ayrıca saklar (saniye altı geçmiş, denetim ve hata ayıklama için). Yoğun kullanımda disk kullanımı artar.">
        <Bool g={g} path="tickStorage" title="Ham fiyatları sakla" />
        <Num g={g} path="tickRetentionDays" title="Saklama süresi" suffix="gün" min={1} max={90} />
      </Group>
    </Loading>
  );
}

function AssetClasses() {
  const q = useQuery({ queryKey: ['asset-classes'], queryFn: () => get<any[]>('/api/asset-classes') });
  const [edit, setEdit] = useState<any>(null);
  if (!q.data) return <Skeleton className="h-64" />;
  return (
    <>
      <Group footer="Pariteler kendi ayarı yoksa sınıfın ayarlarını kullanır. Seans dışında veri gelmemesi 'piyasa kapalı' sayılır, uyarı üretmez.">
        {q.data.map((c) => (
          <Row key={c.id} onClick={() => setEdit(c)} chevron title={c.name}
            subtitle={<>{c.session === '24x7' ? '7/24' : <span className="font-mono">{c.session}</span>} · {c.timezone} · {c.stale_after_seconds} sn{c.provider_order?.length ? ' · özel sağlayıcı sırası' : ''}</>}
            trailing={<span className="text-[13px] tabular">{c.symbols ?? ''}</span>} />
        ))}
      </Group>
      {edit && <ClassSheet c={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function ClassSheet({ c, onClose }: { c: any; onClose: () => void }) {
  const qc = useQueryClient();
  const providers = useProviders();
  const [f, setF] = useState({ name: c.name, session: c.session, timezone: c.timezone, stale_after_seconds: c.stale_after_seconds as number | null, custom: !!c.provider_order?.length, order: (c.provider_order ?? []) as number[] });
  const all = providers.data ?? [];
  const ordered = f.custom ? [...f.order.map((id) => all.find((p) => p.id === id)).filter(Boolean), ...all.filter((p) => !f.order.includes(p.id))] as any[] : [...all].sort((a, b) => a.priority - b.priority);
  const save = useMutation({
    mutationFn: () => patch(`/api/asset-classes/${c.id}`, { name: f.name, session: f.session, timezone: f.timezone, stale_after_seconds: f.stale_after_seconds ?? 180, provider_order: f.custom ? ordered.map((p) => p.id) : [] }),
    onSuccess: () => { toast.success(`${f.name} güncellendi`); void qc.invalidateQueries({ queryKey: ['asset-classes'] }); onClose(); },
    onError: (e: ApiError) => toast.error(e.message),
  });
  return (
    <Sheet open onOpenChange={(v) => !v && onClose()} title={c.name} size="md" footer={<><Button variant="secondary" onClick={onClose}>Vazgeç</Button><Button loading={save.isPending} onClick={() => save.mutate()}>Kaydet</Button></>}>
      <div className="flex flex-col gap-5">
        <Field label="Ad"><TextInput value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="İşlem seansı" hint={<>Günler@saat aralığı (1=Pzt … 7=Paz). Ör. BIST <code className="font-mono">12345@10:00-18:10</code>, forex <code className="font-mono">12345@00:00-24:00,7@23:00-24:00</code>, kripto <code className="font-mono">24x7</code></>}>
          <TextInput value={f.session} onChange={(e) => setF({ ...f, session: e.target.value })} mono />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Saat dilimi"><TextInput value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} mono /></Field>
          <Field label="Bayat sayılma" hint="Veri gelmezse yedeğe geçiş süresi"><NumberInput value={f.stale_after_seconds} onChange={(v) => setF({ ...f, stale_after_seconds: v })} suffix="sn" min={5} /></Field>
        </div>
        <div className="rounded-2xl bg-surface-2 p-4">
          <div className="flex items-center justify-between gap-3"><div><div className="text-[14.5px] font-semibold">Bu sınıf için özel sağlayıcı sırası</div><div className="text-[12.5px] text-ink-2">Ör. BIST hisselerinde istfin önce, Yahoo sonra</div></div><Switch checked={f.custom} onChange={(v) => setF({ ...f, custom: v, order: v ? ordered.map((p) => p.id) : [] })} label="Özel sıra" /></div>
          {f.custom && (
            <div className="mt-3 overflow-hidden rounded-xl bg-surface">
              <SortableList items={ordered} getId={(p) => p.id} onChange={(next) => setF({ ...f, order: next.map((p) => p.id) })} render={(p, i, handle) => (
                <div className={cn('flex items-center gap-2 py-2 pl-1.5 pr-3', i > 0 && 'border-t border-line')}>{handle}<span className="w-5 text-center text-[12.5px] font-bold text-ink-3">{i + 1}</span><Logo name={p.name} light={p.logo_light} dark={p.logo_dark} color={p.template?.color} size={28} rounded="xl" /><span className="text-[14px] font-semibold">{p.name}</span>{!p.enabled && <Badge tone="muted">Kapalı</Badge>}</div>
              )} />
            </div>
          )}
        </div>
      </div>
    </Sheet>
  );
}

function ApiSettings() {
  const g = useSettingsGroup('api');
  return (
    <Loading g={g}>
      <Group title="Varsayılan proje limitleri" footer="Projede veya anahtarda ayrıca limit belirtilmemişse bunlar uygulanır.">
        <Num g={g} path="defaultLimits.rpm" title="Dakikalık istek" min={1} />
        <Num g={g} path="defaultLimits.rpd" title="Günlük istek" min={1} />
        <Num g={g} path="defaultLimits.wsConnections" title="Eşzamanlı canlı bağlantı" description="Anahtar başına" min={1} />
        <Num g={g} path="defaultLimits.wsSubscriptions" title="Bağlantı başına abonelik" min={1} />
      </Group>
      <Group title="İstek sınırları">
        <Num g={g} path="maxQuoteSymbols" title="Tek istekte en fazla parite" min={1} max={1000} />
        <Num g={g} path="maxCandles" title="Tek istekte en fazla mum" min={100} max={50000} />
        <Num g={g} path="streamMinIntervalMs" title="Canlı akışta en kısa aralık" description="0: her değişim anında gönderilir. Bant genişliğini azaltmak için 100-250 ms." suffix="ms" min={0} max={60000} />
      </Group>
      <Group>
        <Bool g={g} path="publicDocs" title="Dokümantasyon herkese açık" description="Kapalıysa /docs yalnızca geçerli API anahtarıyla açılır" />
      </Group>
    </Loading>
  );
}

function StorageSettings() {
  const g = useSettingsGroup('storage');
  const test = useMutation({ mutationFn: () => post('/api/settings/storage/test'), onError: (e: ApiError) => toast.error(e.message) });
  const r2 = g.val('driver') === 'r2';
  return (
    <Loading g={g}>
      <Group title="Depolama yeri">
        <SettingRow title="Dosyalar nereye yazılsın?" description={r2 ? 'Logolar, görseller, log arşivleri ve yedekler Cloudflare R2\'ye yazılır.' : 'Dosyalar sunucunun veri diskinde tutulur (Docker volume).'}>
          <Segmented value={g.val('driver')} onChange={(v) => g.setIn('driver', v)} options={[{ value: 'r2', label: 'Cloudflare R2' }, { value: 'local', label: 'Yerel disk' }]} />
        </SettingRow>
        <Num g={g} path="maxUploadMb" title="En büyük yükleme" suffix="MB" min={0.5} max={50} />
      </Group>
      {r2 && (
        <Group title="Cloudflare R2 bağlantısı" footer={<>Cloudflare panelinde R2 → API tokenlarını yönet bölümünden "Object Read & Write" yetkili token oluşturun. Herkese açık bucket için R2.dev alt alan adı veya kendi alan adınızı bağlayın. Yedekler ve log arşivleri için ayrı, gizli bir bucket önerilir.</>}>
          <Txt g={g} path="r2.accountId" title="Hesap kimliği (Account ID)" mono />
          <Txt g={g} path="r2.accessKeyId" title="Erişim anahtarı kimliği" mono />
          <Secret g={g} path="r2.secretAccessKey" title="Gizli erişim anahtarı" />
          <Txt g={g} path="r2.bucket" title="Herkese açık bucket" description="Logolar ve görseller" placeholder="marketcore-public" mono />
          <Txt g={g} path="r2.publicUrl" title="Herkese açık adres" placeholder="https://cdn.alanadiniz.com" mono />
          <Txt g={g} path="r2.privateBucket" title="Gizli bucket" description="Yedekler ve log arşivleri (isteğe bağlı)" placeholder="marketcore-private" mono />
        </Group>
      )}
      <div className="flex flex-col gap-3">
        <Button variant="secondary" icon={I.play} className="self-start" loading={test.isPending} disabled={g.f.dirty} onClick={() => test.mutate()}>{g.f.dirty ? 'Test için önce kaydedin' : 'Depolamayı test et'}</Button>
        {test.data && (
          <div className={cn('rounded-2xl p-4 text-[14px]', test.data.ok ? 'bg-up-soft' : 'bg-down-soft')}>
            <div className={cn('font-semibold', test.data.ok ? 'text-up' : 'text-down')}>{test.data.message}</div>
            {test.data.details && <div className="mt-1 text-[13px] text-ink-2">Sürücü: {test.data.details.driver} · Herkese açık okuma: {test.data.details.publicRead} · Gizli hedef: {test.data.details.privateTarget}</div>}
          </div>
        )}
      </div>
    </Loading>
  );
}

const CH: { id: 'email' | 'sms' | 'whatsapp'; label: string; icon: IconData }[] = [{ id: 'email', label: 'E-posta', icon: I.mail }, { id: 'sms', label: 'SMS', icon: I.message }, { id: 'whatsapp', label: 'WhatsApp', icon: I.whatsapp }];

function CommsSettings() {
  const g = useSettingsGroup('comms');
  const can = useCan();
  const general = useQuery({ queryKey: ['settings', 'general'], queryFn: () => get<{ value: any }>('/api/settings/general') });
  const [test, setTest] = useState({ channel: 'email', to: '' });
  const ping = useMutation({ mutationFn: () => post<any>('/api/settings/comms/ping'), onError: (e: ApiError) => e.code !== 'SUDO_CANCELLED' && toast.error(e.message) });
  const send = useMutation({ mutationFn: () => post<any>('/api/settings/comms/test', test), onSuccess: (r) => toast.success(`Test mesajı sıraya alındı${r.messageId ? ` (${r.messageId})` : ''}. Durumu Bildirimler → Gönderimler sekmesinde görebilirsiniz.`), onError: (e: ApiError) => toast.error(e.message) });
  const panelUrl = String(general.data?.value?.panelUrl || (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/+$/, '');
  const hookUrl = `${panelUrl}/api/hooks/comms`;
  const on = !!g.val('enabled');
  return (
    <Loading g={g}>
      <Group title="Bağlantı" footer={<>Communication Hub panelinde <b>Projeler → API anahtarları</b> bölümünden <code className="font-mono">message.send</code> (zorunlu), <code className="font-mono">message.read</code> ve <code className="font-mono">otp.send</code> izinli bir anahtar oluşturup buraya yapıştırın. Anahtar şifreli saklanır.</>}>
        <Bool g={g} path="enabled" title="Communication Hub açık" description="Kapalıyken e-posta, SMS ve WhatsApp gönderilmez (Telegram botu ayrıca çalışır)" />
        <Txt g={g} path="baseUrl" title="Servis adresi" placeholder="https://comms-api.rovandcloud.com" mono />
        <Secret g={g} path="apiKey" title="API anahtarı" placeholder="cm_live_..." />
        <div className="flex flex-col gap-3 px-4 py-3.5">
          <Button variant="secondary" icon={I.play} className="self-start" loading={ping.isPending} disabled={g.f.dirty || !g.secrets.apiKey?.set} onClick={() => ping.mutate()}>{g.f.dirty ? 'Test için önce kaydedin' : 'Bağlantıyı test et'}</Button>
          {ping.data && (ping.data.ok ? (
            <div className="rounded-2xl bg-up-soft p-4 text-[14px]">
              <div className="font-semibold text-up">Bağlandı{ping.data.project ? `: ${ping.data.project}` : ''}{ping.data.environment ? ` (${ping.data.environment})` : ''}</div>
              <ul className="mt-2 flex flex-col gap-1.5">
                {ping.data.permissions.map((p: any) => (
                  <li key={p.id} className="flex items-start gap-2 text-[13.5px]">
                    <Icon icon={p.granted === false ? I.alert : I.checkCircle} size={17} className={cn('mt-px shrink-0', p.granted === false ? (p.required ? 'text-down' : 'text-warn') : 'text-up')} />
                    <span><code className="font-mono">{p.id}</code> · {p.label}{p.granted === false ? (p.required ? ' — izin yok, bildirimler gitmez' : ' — izin yok') : p.granted == null ? ' — izin listesi okunamadı' : ''}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="rounded-2xl bg-down-soft p-4 text-[14px]">
              <div className="font-semibold text-down">{ping.data.code}</div>
              <div className="mt-0.5 text-ink-2">{ping.data.message}</div>
              {ping.data.requestId && <div className="mt-1 text-[12.5px] text-ink-3">İstek kimliği: <span className="font-mono">{ping.data.requestId}</span> (Communication Hub → Loglar)</div>}
            </div>
          ))}
        </div>
        <SettingRow title="Mesaj dili"><Segmented value={g.val('language')} onChange={(v) => g.setIn('language', v)} options={[{ value: 'tr', label: 'Türkçe' }, { value: 'en', label: 'İngilizce' }]} /></SettingRow>
      </Group>

      <Group title="Uyarı kanalları" footer="Bildirim kurallarında yalnızca açık kanallar kullanılır. Mesajlar Communication Hub projenizin markası (logo, renk, gönderen adı) ile gider.">
        {CH.map((c) => <Bool key={c.id} g={g} path={`alertChannels.${c.id}`} title={<span className="flex items-center gap-2"><Icon icon={c.icon} size={17} className="text-ink-2" />{c.label}</span>} />)}
      </Group>

      <Group title="Şablonlar" footer={<>WhatsApp'ta işletmenin başlattığı mesajlar için Meta onaylı şablon gerekir. Communication Hub'da <b>Bilgilendirme</b> türünde bir şablon oluşturun, ör. <code className="font-mono">sistem_uyarisi</code>: <i>“{'{{baslik}}'} — {'{{mesaj}}'}”</i>. SMS ve e-postada şablon boş bırakılırsa serbest metin gider (e-postada “Paneli aç” düğmesiyle).</>}>
        <SettingRow title="WhatsApp şablonu" description={!g.val('whatsapp.template') && on && g.val('alertChannels.whatsapp') ? 'Boşken WhatsApp yalnızca size son 24 saatte yazmış kişilere ulaşır.' : 'Onaylı şablon adı'} stack>
          <TextInput value={g.val('whatsapp.template') ?? ''} onChange={(e) => g.setIn('whatsapp.template', e.target.value.trim())} placeholder="sistem_uyarisi" mono />
        </SettingRow>
        <SettingRow title="SMS şablonu" description="İsteğe bağlı" stack><TextInput value={g.val('sms.template') ?? ''} onChange={(e) => g.setIn('sms.template', e.target.value.trim())} placeholder="Boş: serbest metin" mono /></SettingRow>
        <SettingRow title="E-posta şablonu" description="İsteğe bağlı" stack><TextInput value={g.val('email.template') ?? ''} onChange={(e) => g.setIn('email.template', e.target.value.trim())} placeholder="Boş: serbest metin" mono /></SettingRow>
        <div className="grid grid-cols-1 gap-3 px-4 py-3.5 sm:grid-cols-3">
          <Field label="Başlık değişkeni" error={g.f.error('vars.title')}><TextInput value={g.val('vars.title') ?? ''} onChange={(e) => g.setIn('vars.title', e.target.value.trim())} mono /></Field>
          <Field label="Mesaj değişkeni" error={g.f.error('vars.text')}><TextInput value={g.val('vars.text') ?? ''} onChange={(e) => g.setIn('vars.text', e.target.value.trim())} mono /></Field>
          <Field label="Bağlantı değişkeni" optional error={g.f.error('vars.link')}><TextInput value={g.val('vars.link') ?? ''} onChange={(e) => g.setIn('vars.link', e.target.value.trim())} mono /></Field>
        </div>
      </Group>

      <Group title="Teslim durumları" footer={<>Communication Hub → Proje → <b>Webhook'lar</b> bölümünde bu adresi ekleyin; olaylardan <code className="font-mono">message.sent</code>, <code className="font-mono">message.delivered</code>, <code className="font-mono">message.read</code>, <code className="font-mono">message.failed</code> seçin ve verilen gizli anahtarı buraya girin. İstekler imzayla doğrulanır.</>}>
        <div className="flex flex-col gap-2 px-4 py-3.5"><div className="text-[15px] font-semibold">Webhook adresi</div><CopyField value={hookUrl} /></div>
        <Secret g={g} path="webhookSecret" title="Webhook gizli anahtarı" />
        <Bool g={g} path="statusPolling" title="Webhook yoksa durumları sorgula" description="Gönderimlerin durumu dakikada bir sorgulanır (message.read izni gerekir)" />
      </Group>

      <Group title="Telefonla şifre sıfırlama" footer="Açıkken giriş ekranındaki “Şifremi unuttum” sayfasında, hesaba kayıtlı telefona doğrulama kodu gönderme seçeneği çıkar. Anahtarda otp.send izni olmalı; kullanıcıların profilinde telefon numarası kayıtlı olmalı.">
        <Bool g={g} path="otpReset.enabled" title="Telefonla kod ile sıfırlamaya izin ver" />
        {g.val('otpReset.enabled') && <>
          <SettingRow title="Kod kanalı"><Segmented value={g.val('otpReset.channel')} onChange={(v) => g.setIn('otpReset.channel', v)} options={[{ value: 'whatsapp', label: 'WhatsApp' }, { value: 'sms', label: 'SMS' }, { value: 'telegram', label: 'Telegram' }]} /></SettingRow>
          <SettingRow title="Yedek kanal" description="Kod ilk kanaldan iletilemezse"><Segmented value={g.val('otpReset.fallback')} onChange={(v) => g.setIn('otpReset.fallback', v)} options={[{ value: 'none', label: 'Yok' }, { value: 'sms', label: 'SMS' }, { value: 'whatsapp', label: 'WhatsApp' }]} /></SettingRow>
        </>}
      </Group>

      <Group title={<span className="flex items-center gap-1.5"><Icon icon={I.telegram} size={15} />Telegram uyarıları</span>} footer="Communication Hub Telegram'dan yalnızca doğrulama kodu gönderir; uyarılar için kendi botunuz kullanılır. @BotFather ile bot oluşturup belirteci girin; kişiler bota /start yazdıktan sonra sohbet kimliklerini bildirim kişisine ekleyin.">
        <Bool g={g} path="telegram.enabled" title="Telegram botu açık" />
        {g.val('telegram.enabled') && <Secret g={g} path="telegram.botToken" title="Bot belirteci" />}
      </Group>

      {can('settings.edit') && (
        <Group title="Test gönderimi" footer={g.f.dirty ? 'Test etmeden önce değişiklikleri kaydedin.' : 'Gönderim, Bildirimler → Gönderimler sekmesinde durumuyla görünür.'}>
          <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-[150px_1fr_auto]">
            <Select value={test.channel} onChange={(v) => setTest({ ...test, channel: v })} options={[...CH.map((c) => ({ value: c.id, label: c.label })), { value: 'telegram', label: 'Telegram' }]} />
            <TextInput value={test.to} onChange={(e) => setTest({ ...test, to: e.target.value })} placeholder={test.channel === 'email' ? 'ornek@alanadi.com' : test.channel === 'telegram' ? 'Sohbet kimliği' : '+905xxxxxxxxx'} />
            <Button icon={I.send} loading={send.isPending} disabled={g.f.dirty || test.to.length < 3} onClick={() => send.mutate()}>Gönder</Button>
          </div>
        </Group>
      )}
    </Loading>
  );
}

function BackupSettings() {
  const g = useSettingsGroup('backup');
  return (
    <Loading g={g}>
      <Group footer="Yedek, pg_dump ile sıkıştırılmış biçimde alınır. Depolamada gizli bucket tanımlıysa R2'ye, değilse sunucu diskine yazılır. Sistem durumu sayfasından elle yedek alıp indirebilirsiniz.">
        <Bool g={g} path="enabled" title="Günlük otomatik yedek" />
        <Num g={g} path="hour" title="Yedek saati" description="Genel ayarlardaki saat dilimine göre" suffix=":00" min={0} max={23} />
        <Num g={g} path="keepDays" title="Saklama süresi" suffix="gün" min={1} max={365} />
      </Group>
    </Loading>
  );
}

function LogSettings() {
  const g = useSettingsGroup('logs');
  return (
    <Loading g={g}>
      <Group footer="Süresi dolan kayıtlar her gece silinir. Arşiv açıksa silinmeden önce sıkıştırılıp depolamaya yazılır.">
        <Num g={g} path="retentionDays" title="Olay günlüğü" suffix="gün" min={1} max={3650} />
        <Num g={g} path="auditRetentionDays" title="Denetim kaydı" suffix="gün" min={30} max={3650} />
        <Bool g={g} path="archive" title="Silmeden önce arşivle" />
      </Group>
    </Loading>
  );
}

// ---- Akıllı koruma + IP Management API (Engelleme sayfasında kullanılır) ------------------------
export function ProtectionSettings() {
  const g = useSettingsGroup('protection');
  const ip = useSettingsGroup('ipApi');
  const can = useCan();
  const test = useMutation({ mutationFn: () => post('/api/security/ip-api/test'), onError: (e: ApiError) => e.code !== 'SUDO_CANCELLED' && toast.error(e.message) });
  return (
    <div className="flex flex-col gap-7">
      <Loading g={g}>
        <Group title="Akıllı koruma" footer="Her IP için şüphe puanı tutulur: limit aşımı, geçersiz anahtar denemesi, tarama (ör. /wp-admin, /.env) puan ekler ve zamanla azalır. Puan eşiği geçince IP engellenir.">
          <Bool g={g} path="enabled" title="Otomatik engelleme" description="Kapalıyken yalnızca elle engelleme çalışır" />
          <SettingRow title="Çalışma şekli" description={g.val('mode') === 'block' ? 'Şüpheli IP\'ler engellenir.' : 'Yalnızca olay kaydedilir; kimse engellenmez (ilk günler için önerilir).'}>
            <Segmented value={g.val('mode')} onChange={(v) => g.setIn('mode', v)} options={[{ value: 'block', label: 'Engelle' }, { value: 'monitor', label: 'Sadece izle' }]} />
          </SettingRow>
          <Num g={g} path="scoreThreshold" title="Engelleme eşiği" description="Puan bu değeri geçince engellenir" min={10} />
          <Num g={g} path="blockMinutes" title="Engel süresi" suffix="dk" min={1} />
        </Group>
        <Group title="IP başına limitler" footer="Anahtar limitlerinden bağımsızdır; aynı IP'den gelen toplam trafiği sınırlar. İzin listesindeki IP'ler etkilenmez.">
          <Num g={g} path="limits.perIpRps" title="Saniyede istek" min={1} />
          <Num g={g} path="limits.perIpRpm" title="Dakikada istek" min={1} />
          <Num g={g} path="limits.authFailPerMin" title="Dakikada hatalı anahtar" min={1} />
          <Num g={g} path="limits.notFoundPerMin" title="Dakikada 404" min={1} />
          <Num g={g} path="limits.wsConnPerIp" title="Eşzamanlı WebSocket" min={1} />
        </Group>
        <Group title="Sunucu seviyesine taşıma" footer="Aynı IP kısa sürede tekrar tekrar engellenirse IP Management API ile sunucu firewall'una ve tüm Cloudflare alan adlarınıza eklenir.">
          <Bool g={g} path="escalate.enabled" title="Tekrarlayanları sunucuda engelle" />
          {g.val('escalate.enabled') && <>
            <Num g={g} path="escalate.offenses" title="Engel sayısı" description="Bu kadar uygulama engelinden sonra" min={1} max={100} />
            <Num g={g} path="escalate.windowHours" title="Zaman penceresi" suffix="saat" min={1} />
            <SettingRow title="Sunucu engel süresi"><Select value={g.val('escalate.duration')} onChange={(v) => g.setIn('escalate.duration', v)} className="sm:w-40" options={[{ value: '30m', label: '30 dakika' }, { value: '24h', label: '24 saat' }, { value: '7d', label: '7 gün' }, { value: 'permanent', label: 'Kalıcı' }]} /></SettingRow>
          </>}
        </Group>
        <Group title="Gerçek IP tespiti" footer="Cloudflare arkasındaysanız açık bırakın: ziyaretçinin IP'si yalnızca Cloudflare adreslerinden gelen CF-Connecting-IP başlığından okunur; sahte başlıklar dikkate alınmaz.">
          <Bool g={g} path="behindCloudflare" title="Cloudflare arkasında" />
          <SettingRow title="Güvenilen vekil sunucular" description="Traefik/Dokploy gibi önünüzdeki sunucuların IP veya CIDR'ı" stack>
            <TagInput value={g.val('trustedProxies') ?? []} onChange={(v) => g.setIn('trustedProxies', v)} placeholder="10.0.0.0/8" />
          </SettingRow>
        </Group>
      </Loading>
      <Loading g={ip}>
        <Group title="IP Management API" footer="Sunucu firewall'u ve Cloudflare engellemesi bu servis üzerinden yapılır. Korunan IP'ler, özel ağ ve Cloudflare adresleri asla gönderilmez; yalnızca bu sistemin eklediği engeller kaldırılır.">
          <Bool g={ip} path="enabled" title="Entegrasyon açık" />
          <Txt g={ip} path="url" title="Servis adresi" mono placeholder="https://ip-api.rovandcloud.com" />
          <Secret g={ip} path="apiKey" title="API anahtarı" description="5 hatalı deneme tüm projeleri kilitler; anahtarı dikkatle girin" />
          <Bool g={ip} path="syncManualBlocks" title="Elle sunucu engellerini de gönder" />
          <SettingRow title="Korunan IP'ler" description="Bu adresler hiçbir koşulda engellenmez (sunucunuzun kendi adresleri)" stack>
            <TagInput value={ip.val('protectedIps') ?? []} onChange={(v) => ip.setIn('protectedIps', v)} />
          </SettingRow>
        </Group>
        {can('security.edit') && (
          <div className="flex flex-col gap-3">
            <Button variant="secondary" icon={I.play} className="self-start" loading={test.isPending} disabled={ip.f.dirty} onClick={() => test.mutate()}>{ip.f.dirty ? 'Test için önce kaydedin' : 'Bağlantıyı test et'}</Button>
            {test.data && test.data.steps.map((s: any, i: number) => (
              <div key={i} className={cn('flex gap-3 rounded-2xl p-3.5 text-[14px]', s.ok ? 'bg-up-soft' : 'bg-down-soft')}>
                <Icon icon={s.ok ? I.checkCircle : I.alert} size={19} className={s.ok ? 'text-up' : 'text-down'} />
                <div><div className="font-semibold">{s.name}</div><div className="text-[13px] text-ink-2">{s.message}</div></div>
              </div>
            ))}
          </div>
        )}
      </Loading>
    </div>
  );
}

export type { FormApi };
