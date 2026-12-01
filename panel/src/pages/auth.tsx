import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { post, ApiError } from '../lib/api';
import { passwordHint, useIsDark, useSession } from '../lib/session';
import { Button, Field, Segmented, Switch, TextInput, Spinner } from '../ui/core';
import { Icon, I } from '../ui/icons';

function AuthFrame({ title, subtitle, children, footer }: { title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  const { state } = useSession();
  const dark = useIsDark();
  const logo = (dark && state?.site?.logoDark) || state?.site?.logoLight;
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-[420px]">
        <div className="mb-8 flex items-center gap-2.5">
          {logo ? <img src={logo} alt="" className="h-9 w-9 rounded-[10px] object-contain" /> :
            <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-accent text-white"><Icon icon={I.chart} size={21} stroke={2.2} /></span>}
          <span className="text-[17px] font-extrabold tracking-[-0.01em]">{state?.site?.name ?? 'MarketCore'}</span>
        </div>
        <h1 className="text-[30px] font-extrabold leading-[1.1] tracking-[-0.025em]">{title}</h1>
        {subtitle && <p className="mt-2 text-[15px] leading-relaxed text-ink-2">{subtitle}</p>}
        <div className="mt-7 rounded-[var(--radius-card)] bg-surface p-5 sm:p-6">{children}</div>
        {footer && <div className="mt-5 text-center text-[14px] text-ink-2">{footer}</div>}
      </div>
    </div>
  );
}

export function Login() {
  const { state, refresh } = useSession();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'password' | 'mfa'>('password');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [recovery, setRecovery] = useState(false);

  useEffect(() => { if (state?.session && !state.session.mfaPassed) setStep('mfa'); }, [state?.session]);
  if (state?.setupRequired) return <Navigate to="/kurulum" replace />;
  if (state?.session?.mfaPassed) return <Navigate to={params.get('next') || '/'} replace />;

  const done = async () => {
    qc.clear();
    await refresh();
    nav(params.get('next')?.startsWith('/') ? params.get('next')! : '/', { replace: true });
  };

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      if (step === 'password') {
        const r = await post<{ mfaRequired: boolean }>('/api/auth/login', { email, password });
        if (r.mfaRequired) { setStep('mfa'); setBusy(false); return; }
        await done();
      } else {
        await post('/api/auth/mfa', { code });
        await done();
      }
    } catch (e) {
      const ae = e as ApiError;
      setErr(ae.message);
      if (ae.code === 'UNAUTHENTICATED') setStep('password');
    } finally { setBusy(false); }
  };

  return (
    <AuthFrame title={step === 'password' ? 'Giriş yapın' : 'İki adımlı doğrulama'} subtitle={step === 'mfa' ? (recovery ? 'Kurtarma kodlarınızdan birini girin.' : 'Doğrulama uygulamanızdaki 6 haneli kodu girin.') : 'Yönetim paneline erişmek için hesabınızla giriş yapın.'}
      footer={step === 'password' && <Link to="/sifremi-unuttum" className="font-semibold text-accent-text">Şifremi unuttum</Link>}>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        {step === 'password' ? (
          <>
            <Field label="E-posta"><TextInput type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required /></Field>
            <Field label="Şifre"><TextInput type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
          </>
        ) : (
          <Field label={recovery ? 'Kurtarma kodu' : 'Doğrulama kodu'}>
            <TextInput inputMode={recovery ? 'text' : 'numeric'} autoComplete="one-time-code" value={code} maxLength={recovery ? 20 : 6} placeholder={recovery ? 'ABCDE-FGHJK' : '123456'}
              onChange={(e) => setCode(recovery ? e.target.value.toUpperCase() : e.target.value.replace(/\D/g, ''))} autoFocus className="text-center text-[22px] tracking-[0.3em] font-bold tabular h-14" />
          </Field>
        )}
        {err && <div className="flex gap-2 rounded-xl bg-down-soft px-3.5 py-3 text-[14px] font-medium text-down" role="alert"><Icon icon={I.alert} size={18} className="shrink-0 mt-px" />{err}</div>}
        <Button type="submit" size="lg" full loading={busy} disabled={step === 'password' ? !email || !password : recovery ? code.length < 8 : code.length !== 6}>{step === 'password' ? 'Giriş yap' : 'Doğrula'}</Button>
        {step === 'mfa' && <button type="button" className="text-[14px] font-semibold text-accent-text" onClick={() => { setRecovery(!recovery); setCode(''); }}>{recovery ? 'Doğrulama uygulaması kodu kullan' : 'Kurtarma kodu kullan'}</button>}
      </form>
    </AuthFrame>
  );
}

export function Setup() {
  const { state, refresh } = useSession();
  const nav = useNavigate();
  const [f, setF] = useState({ token: '', name: '', email: '', password: '', password2: '', starter: true });
  const [busy, setBusy] = useState(false);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  if (state && !state.setupRequired) return <Navigate to="/giris" replace />;
  if (!state) return <div className="flex min-h-screen items-center justify-center"><Spinner /></div>;
  const submit = async () => {
    if (f.password !== f.password2) { setErrs({ password2: 'Şifreler eşleşmiyor' }); return; }
    setBusy(true); setErr(null); setErrs({});
    try {
      const r = await post<{ starter: { providers: number; symbols: number } | null }>('/api/auth/setup', { token: f.token, name: f.name, email: f.email, password: f.password, starter: f.starter });
      if (r.starter) toast.success(`Kurulum tamam: ${r.starter.providers} sağlayıcı ve ${r.starter.symbols} parite eklendi`);
      await refresh();
      nav('/', { replace: true });
    } catch (e) { const ae = e as ApiError; setErr(ae.message); if (ae.fields) setErrs(ae.fields); }
    finally { setBusy(false); }
  };
  return (
    <AuthFrame title="Kuruluma hoş geldiniz" subtitle="İlk yönetici hesabını oluşturun. Kurulum kodu, yönetim servisinin (admin) loglarında yazar.">
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Kurulum kodu" hint="Dokploy → admin servisi → Logs: “İLK KURULUM KODU”" error={errs.token}><TextInput value={f.token} onChange={(e) => setF({ ...f, token: e.target.value.trim() })} mono autoFocus required /></Field>
        <Field label="Adınız" error={errs.name}><TextInput value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="name" required /></Field>
        <Field label="E-posta" error={errs.email}><TextInput type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="username" required /></Field>
        <Field label="Şifre" hint={passwordHint(state?.policy?.passwordMinLength)} error={errs.password}><TextInput type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" required /></Field>
        <Field label="Şifre (tekrar)" error={errs.password2}><TextInput type="password" value={f.password2} onChange={(e) => setF({ ...f, password2: e.target.value })} autoComplete="new-password" required /></Field>
        <div className="flex items-start gap-3 rounded-2xl bg-surface-2 p-4">
          <div className="flex-1">
            <div className="text-[15px] font-semibold">Başlangıç paketini kur</div>
            <div className="mt-0.5 text-[13px] leading-snug text-ink-2">Anahtarsız ücretsiz kaynaklar (Binance, TradingView botu, Yahoo, TCMB), dolar, euro, gram altın, BIST ve kripto dahil 42 parite ve iki haber kaynağı. Sonradan değiştirilebilir.</div>
          </div>
          <Switch checked={f.starter} onChange={(v) => setF({ ...f, starter: v })} label="Başlangıç paketi" />
        </div>
        {err && <div className="flex gap-2 rounded-xl bg-down-soft px-3.5 py-3 text-[14px] font-medium text-down" role="alert"><Icon icon={I.alert} size={18} className="shrink-0 mt-px" />{err}</div>}
        <Button type="submit" size="lg" full loading={busy}>Kurulumu tamamla</Button>
      </form>
    </AuthFrame>
  );
}

export function Forgot() {
  const { state } = useSession();
  const phone = !!state?.features?.phoneReset;
  const [mode, setMode] = useState<'email' | 'phone'>('email');
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <AuthFrame title="Şifre sıfırlama" subtitle={mode === 'email' ? 'Hesabınızın e-posta adresini girin; sıfırlama bağlantısı gönderelim.' : 'Hesabınıza kayıtlı telefona doğrulama kodu gönderelim.'}
      footer={<Link to="/giris" className="font-semibold text-accent-text">Girişe dön</Link>}>
      {phone && !sent && <div className="mb-5"><Segmented value={mode} onChange={setMode} options={[{ value: 'email', label: 'E-posta ile', icon: I.mail }, { value: 'phone', label: 'Telefonla kod', icon: I.phone }]} /></div>}
      {mode === 'phone' ? <PhoneReset email={email} setEmail={setEmail} /> : sent ? (
        <div className="flex gap-3 text-[15px] leading-relaxed"><Icon icon={I.mail} size={22} className="shrink-0 text-accent-text" />Bu e-posta kayıtlıysa sıfırlama bağlantısı gönderildi. Bağlantı 30 dakika geçerlidir.</div>
      ) : (
        <form className="flex flex-col gap-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await post('/api/auth/forgot', { email }); setSent(true); } catch (er) { toast.error((er as Error).message); } finally { setBusy(false); } }}>
          <Field label="E-posta"><TextInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required /></Field>
          <Button type="submit" size="lg" full loading={busy}>Bağlantı gönder</Button>
        </form>
      )}
    </AuthFrame>
  );
}

/** Sunucudan gelen saniyeden geri sayım (cihaz saati yanlış olsa da doğru sayar). */
function useCountdown(seconds: number, key: number) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const endsAt = Date.now() + seconds * 1000;
    setLeft(seconds);
    if (!seconds) return;
    const t = setInterval(() => { const l = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)); setLeft(l); if (!l) clearInterval(t); }, 250);
    return () => clearInterval(t);
  }, [seconds, key]);
  return left;
}
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

function PhoneReset({ email, setEmail }: { email: string; setEmail: (v: string) => void }) {
  const { state } = useSession();
  const nav = useNavigate();
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [timers, setTimers] = useState({ resend: 0, expires: 0, k: 0 });
  const resendLeft = useCountdown(timers.resend, timers.k);
  const codeLeft = useCountdown(timers.expires, timers.k);
  const send = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await post<{ resendIn: number; expiresIn: number }>('/api/auth/forgot-phone', { email });
      setTimers({ resend: r.resendIn ?? 30, expires: r.expiresIn ?? 300, k: Date.now() });
      setStep('code');
    } catch (er) {
      const m = (er as Error).message;
      const sec = Number(m.match(/(\d+) saniye/)?.[1] ?? 0);
      if (sec) {
        // Kısa süre önce kod istenmiş: o kod hâlâ geçerli; kod ekranında geri sayımla devam edilir
        setTimers({ resend: sec, expires: codeLeft > 0 ? codeLeft : 270 + sec, k: Date.now() });
        if (step === 'email') { setStep('code'); return; }
      }
      setErr(m);
    } finally { setBusy(false); }
  };
  if (step === 'email') {
    return (
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Field label="E-posta" hint="Kod, bu hesaba kayıtlı telefon numarasına gönderilir."><TextInput type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required /></Field>
        {err && <div className="rounded-xl bg-down-soft px-3.5 py-3 text-[14px] font-medium text-down" role="alert">{err}</div>}
        <Button type="submit" size="lg" full loading={busy}>Kod gönder</Button>
      </form>
    );
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={async (e) => {
      e.preventDefault();
      if (pw !== pw2) return setErr('Şifreler eşleşmiyor');
      setBusy(true); setErr(null);
      try {
        await post('/api/auth/reset-phone', { email, code, password: pw });
        toast.success('Şifreniz değiştirildi. Yeni şifrenizle giriş yapın.');
        nav('/giris', { replace: true });
      } catch (er) { setErr((er as Error).message); } finally { setBusy(false); }
    }}>
      <p className="text-[14px] leading-relaxed text-ink-2">Hesap kayıtlıysa ve telefon numarası tanımlıysa kod gönderildi. {codeLeft > 0 ? `Kod ${mmss(codeLeft)} içinde geçersiz olacak.` : 'Kodun süresi doldu; yeni kod isteyin.'}</p>
      <Field label="Doğrulama kodu"><TextInput value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 8))} inputMode="numeric" autoComplete="one-time-code" placeholder="000000" className="text-center text-[22px] tracking-[0.4em]" autoFocus required /></Field>
      <Field label="Yeni şifre" hint={passwordHint(state?.policy?.passwordMinLength)}><TextInput type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required /></Field>
      <Field label="Yeni şifre (tekrar)"><TextInput type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required /></Field>
      {err && <div className="rounded-xl bg-down-soft px-3.5 py-3 text-[14px] font-medium text-down" role="alert">{err}</div>}
      <Button type="submit" size="lg" full loading={busy} disabled={code.length < 4}>Şifreyi değiştir</Button>
      <Button type="button" variant="plain" disabled={resendLeft > 0 || busy} onClick={() => void send()}>{resendLeft > 0 ? `Tekrar gönder (${mmss(resendLeft)})` : 'Kodu tekrar gönder'}</Button>
    </form>
  );
}

export function Reset() {
  const { state } = useSession();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const token = params.get('token') ?? '';
  return (
    <AuthFrame title="Yeni şifre belirleyin" footer={<Link to="/giris" className="font-semibold text-accent-text">Girişe dön</Link>}>
      <form className="flex flex-col gap-4" onSubmit={async (e) => {
        e.preventDefault();
        if (pw !== pw2) return setErr('Şifreler eşleşmiyor');
        setBusy(true); setErr(null);
        try { await post('/api/auth/reset', { token, password: pw }); toast.success('Şifreniz değiştirildi. Yeni şifrenizle giriş yapın.'); nav('/giris', { replace: true }); }
        catch (er) { setErr((er as Error).message); } finally { setBusy(false); }
      }}>
        <Field label="Yeni şifre" hint={passwordHint(state?.policy?.passwordMinLength)}><TextInput type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus required /></Field>
        <Field label="Yeni şifre (tekrar)"><TextInput type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required /></Field>
        {err && <div className="rounded-xl bg-down-soft px-3.5 py-3 text-[14px] font-medium text-down" role="alert">{err}</div>}
        <Button type="submit" size="lg" full loading={busy} disabled={!token}>Şifreyi değiştir</Button>
        {!token && <p className="text-[13px] text-down">Bağlantı eksik. E-postadaki bağlantıyı kullanın.</p>}
      </form>
    </AuthFrame>
  );
}
