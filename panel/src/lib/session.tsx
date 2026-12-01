import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, setAuthErrorHandler } from './api';

export interface SessionUser { id: string; email: string; name: string; avatarUrl: string | null; role: string; totpEnabled: boolean }
export interface AuthState {
  setupRequired: boolean;
  site: { name: string; logoLight: string; logoDark: string; apiUrl?: string };
  ip?: string;
  features?: { phoneReset: boolean };
  policy?: { passwordMinLength: number };
  session: null | { mfaPassed: boolean; mfaSetupRequired: boolean; mustChangePassword: boolean; user: SessionUser; permissions: string[] };
}

interface Ctx {
  state: AuthState | undefined;
  loading: boolean;
  refresh: () => Promise<unknown>;
  can: (perm: string) => boolean;
  logout: () => Promise<void>;
}

const SessionCtx = createContext<Ctx>(null!);

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['auth-state'], queryFn: () => get<AuthState>('/api/auth/state'), staleTime: 60_000, retry: 1 });
  useEffect(() => {
    setAuthErrorHandler(() => { void qc.invalidateQueries({ queryKey: ['auth-state'] }); });
  }, [qc]);
  useEffect(() => {
    if (q.data?.site?.name) document.title = `${q.data.site.name} · Yönetim`;
  }, [q.data?.site?.name]);
  const perms = q.data?.session?.permissions;
  const can = useCallback((p: string) => !!perms && (perms.includes('*') || perms.includes(p)), [perms]);
  const logout = useCallback(async () => {
    await post('/api/auth/logout').catch(() => {});
    qc.clear();
    await qc.invalidateQueries({ queryKey: ['auth-state'] });
    window.location.href = '/giris';
  }, [qc]);
  const value = useMemo(() => ({ state: q.data, loading: q.isLoading, refresh: q.refetch, can, logout }), [q.data, q.isLoading, q.refetch, can, logout]);
  return <SessionCtx.Provider value={value}>{children}</SessionCtx.Provider>;
}

export const useSession = () => useContext(SessionCtx);
export const useCan = () => useContext(SessionCtx).can;

// ---- Tema -------------------------------------------------------------------------
export type ThemeMode = 'light' | 'dark' | 'system';
export function useTheme(): [ThemeMode, (m: ThemeMode) => void, boolean] {
  const [mode, setMode] = useState<ThemeMode>(() => (localStorage.getItem('mc-theme') as ThemeMode) || 'system');
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const d = mode === 'dark' || (mode === 'system' && mq.matches);
      document.documentElement.classList.toggle('dark', d);
      document.querySelector('meta[name="theme-color"]:not([media])')?.remove();
      setDark(d);
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [mode]);
  const set = (m: ThemeMode) => { localStorage.setItem('mc-theme', m); setMode(m); window.dispatchEvent(new Event('mc-theme')); };
  return [mode, set, dark];
}

/** Tema değişince yeniden çizim gereken bileşenler (grafikler, logolar) için. */
export function useIsDark() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(document.documentElement.classList.contains('dark')));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

/** Şifre kuralı açıklaması (sunucudaki politikayla aynı). */
export function passwordHint(min = 10) {
  return `En az ${min} karakter; büyük harf, küçük harf, rakam ve sembolden en az üçü.`;
}
