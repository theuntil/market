import './styles.css';
import { StrictMode, Suspense, lazy, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Tooltip } from 'radix-ui';
import { Toaster } from 'sonner';
import { SessionProvider, useSession } from './lib/session';
import { ApiError } from './lib/api';
import { DialogHosts } from './ui/sheet';
import { SaveBarHost } from './ui/savebar';
import { Spinner } from './ui/core';
import { Shell } from './layout/shell';
import { Login, Setup, Forgot, Reset } from './pages/auth';

const Dashboard = lazy(() => import('./pages/dashboard'));
const Symbols = lazy(() => import('./pages/symbols'));
const Rates = lazy(() => import('./pages/rates'));
const Markets = lazy(() => import('./pages/markets'));
const HistoryPage = lazy(() => import('./pages/history'));
const SymbolDetail = lazy(() => import('./pages/symbol-detail'));
const Providers = lazy(() => import('./pages/providers'));
const ProviderDetail = lazy(() => import('./pages/provider-detail'));
const Projects = lazy(() => import('./pages/projects'));
const ProjectDetail = lazy(() => import('./pages/project-detail'));
const News = lazy(() => import('./pages/news'));
const Stats = lazy(() => import('./pages/stats'));
const System = lazy(() => import('./pages/system'));
const Logs = lazy(() => import('./pages/logs'));
const Security = lazy(() => import('./pages/security'));
const Audit = lazy(() => import('./pages/audit'));
const Notifications = lazy(() => import('./pages/notifications'));
const Users = lazy(() => import('./pages/users'));
const Settings = lazy(() => import('./pages/settings'));
const Profile = lazy(() => import('./pages/profile'));

// Yeni sürüm yayınlandıktan sonra açık kalan eski sekme, artık olmayan sayfa parçasını isterse sayfayı bir kez yenile
window.addEventListener('vite:preloadError', (e) => {
  const last = Number(sessionStorage.getItem('mc:reloaded') ?? 0);
  if (Date.now() - last > 30_000) {
    e.preventDefault();
    sessionStorage.setItem('mc:reloaded', String(Date.now()));
    window.location.reload();
  }
});

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      refetchOnWindowFocus: true,
      retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2,
    },
  },
});

export function Splash() {
  return <div className="flex min-h-[60vh] items-center justify-center text-ink-3"><Spinner size={26} /></div>;
}

function Protected({ children }: { children: ReactNode }) {
  const { state, loading } = useSession();
  const loc = useLocation();
  if (loading || !state) return <div className="flex min-h-screen items-center justify-center text-ink-3"><Spinner size={28} /></div>;
  if (state.setupRequired) return <Navigate to="/kurulum" replace />;
  const s = state.session;
  if (!s || !s.mfaPassed) return <Navigate to={`/giris${loc.pathname !== '/' ? `?next=${encodeURIComponent(loc.pathname + loc.search)}` : ''}`} replace />;
  if ((s.mustChangePassword || s.mfaSetupRequired) && loc.pathname !== '/profil') return <Navigate to="/profil" replace />;
  return <>{children}</>;
}

const page = (el: ReactNode) => <Suspense fallback={<Splash />}>{el}</Suspense>;

const router = createBrowserRouter([
  { path: '/giris', element: <Login /> },
  { path: '/kurulum', element: <Setup /> },
  { path: '/sifremi-unuttum', element: <Forgot /> },
  { path: '/sifre-sifirla', element: <Reset /> },
  {
    element: <Protected><SaveBarHost><Shell /></SaveBarHost></Protected>,
    children: [
      { path: '/', element: page(<Dashboard />) },
      { path: '/pariteler', element: page(<Symbols />) },
      { path: '/pariteler/:id', element: page(<SymbolDetail />) },
      { path: '/kurlar', element: page(<Rates />) },
      { path: '/piyasalar', element: page(<Markets />) },
      { path: '/gecmis', element: page(<HistoryPage />) },
      { path: '/saglayicilar', element: page(<Providers />) },
      { path: '/saglayicilar/:id', element: page(<ProviderDetail />) },
      { path: '/projeler', element: page(<Projects />) },
      { path: '/projeler/:id', element: page(<ProjectDetail />) },
      { path: '/haberler', element: page(<News />) },
      { path: '/istatistikler', element: page(<Stats />) },
      { path: '/sistem', element: page(<System />) },
      { path: '/loglar', element: page(<Logs />) },
      { path: '/guvenlik', element: page(<Security />) },
      { path: '/denetim', element: page(<Audit />) },
      { path: '/bildirimler', element: page(<Notifications />) },
      { path: '/kullanicilar', element: page(<Users />) },
      { path: '/ayarlar', element: page(<Settings />) },
      { path: '/profil', element: page(<Profile />) },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);



createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <Tooltip.Provider delayDuration={350}>
        <SessionProvider>
          <DialogHosts>
            <RouterProvider router={router} />
          </DialogHosts>
        </SessionProvider>
      </Tooltip.Provider>
      <Toaster position="top-center" closeButton={false} duration={3200} gap={8} offset={16} />
    </QueryClientProvider>
  </StrictMode>,
);
