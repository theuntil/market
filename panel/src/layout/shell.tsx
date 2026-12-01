import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { motion } from 'motion/react';
import { useQuery } from '@tanstack/react-query';
import { useSession, useTheme, type ThemeMode } from '../lib/session';
import { get } from '../lib/api';
import { Icon, I } from '../ui/icons';
import { Kbd, Logo, Menu, Segmented, cn } from '../ui/core';
import { Sheet } from '../ui/sheet';
import { NAV, TABS } from './nav';
import { CommandPalette } from './command';

function Brand({ compact }: { compact?: boolean }) {
  const { state } = useSession();
  const site = state?.site;
  return (
    <div className="flex items-center gap-2.5 min-w-0">
      {site?.logoLight || site?.logoDark ? <Logo name={site?.name ?? 'MC'} light={site?.logoLight} dark={site?.logoDark} size={30} rounded="xl" /> : (
        <span className="flex h-[30px] w-[30px] items-center justify-center rounded-[9px] bg-accent text-white"><Icon icon={I.chart} size={18} stroke={2.2} /></span>
      )}
      {!compact && <span className="truncate text-[16px] font-extrabold tracking-[-0.01em]">{site?.name ?? 'MarketCore'}</span>}
    </div>
  );
}

function ThemeSwitch() {
  const [mode, setMode] = useTheme();
  return (
    <Segmented<ThemeMode> size="sm" value={mode} onChange={setMode} options={[
      { value: 'light', label: 'Açık', icon: I.sun }, { value: 'dark', label: 'Koyu', icon: I.moon }, { value: 'system', label: 'Sistem' },
    ]} />
  );
}

/** Açık olay sayısı rozeti (kenar çubuğunda bildirimler yanında). */
function useOpenIncidents(enabled: boolean) {
  return useQuery({ queryKey: ['incidents-open-count'], queryFn: () => get<any[]>('/api/incidents', { status: 'open', limit: 50 }), refetchInterval: 30_000, enabled, select: (d) => d.length });
}

export function Shell() {
  const { state, can, logout } = useSession();
  const user = state?.session?.user;
  const [cmd, setCmd] = useState(false);
  const [more, setMore] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  const incidents = useOpenIncidents(can('notifications.view'));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setCmd((v) => !v); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => { setMore(false); window.scrollTo({ top: 0 }); }, [loc.pathname]);

  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => can(i.perm)) })).filter((g) => g.items.length);
  const isActive = (to: string) => (to === '/' ? loc.pathname === '/' : loc.pathname.startsWith(to));

  return (
    <div className="min-h-screen">
      {/* Masaüstü kenar çubuğu */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[264px] flex-col border-r border-line bg-[var(--glass)] backdrop-blur-xl lg:flex">
        <div className="flex h-14 items-center px-5"><Brand /></div>
        <div className="px-3 pb-2">
          <button type="button" onClick={() => setCmd(true)} className="flex h-10 w-full items-center gap-2.5 rounded-full bg-surface-2 px-3.5 text-[14px] text-ink-3 hover:text-ink-2">
            <Icon icon={I.search} size={17} /><span className="flex-1 text-left">Ara</span><Kbd>⌘K</Kbd>
          </button>
        </div>
        <nav className="flex-1 overflow-y-auto px-3 pb-4" aria-label="Ana menü">
          {groups.map((g, gi) => (
            <div key={gi} className="mt-3 first:mt-1">
              {g.label && <div className="px-3 pb-1 text-[12px] font-semibold text-ink-3">{g.label}</div>}
              {g.items.map((i) => (
                <NavLink key={i.to} to={i.to} end={i.to === '/'} className={() => cn('relative flex h-9 items-center gap-3 rounded-full px-3 text-[14.5px] font-semibold transition-colors', isActive(i.to) ? 'text-ink' : 'text-ink-2 hover:bg-surface-2/70 hover:text-ink')}>
                  {isActive(i.to) && <motion.span layoutId="nav-active" className="absolute inset-0 rounded-full bg-surface shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-surface-2" transition={{ type: 'spring', stiffness: 550, damping: 42 }} />}
                  <Icon icon={i.icon} size={19} className={cn('relative', isActive(i.to) && 'text-accent-text')} />
                  <span className="relative flex-1">{i.label}</span>
                  {i.to === '/bildirimler' && !!incidents.data && <span className="relative rounded-full bg-down px-1.5 text-[11px] font-bold text-white tabular">{incidents.data}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="border-t border-line p-2.5">
          <div className="mb-2 flex justify-center"><ThemeSwitch /></div>
          <Menu
            trigger={
              <button type="button" className="flex w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-left hover:bg-surface-2/70">
                <Logo name={user?.name ?? '?'} light={user?.avatarUrl} size={34} />
                <div className="min-w-0 flex-1"><div className="truncate text-[14px] font-bold">{user?.name}</div><div className="truncate text-[12.5px] text-ink-2">{user?.role}</div></div>
                <Icon icon={I.more} size={18} className="text-ink-3" />
              </button>
            }
            items={[{ label: 'Profilim', icon: I.user, onSelect: () => nav('/profil') }, 'sep', { label: 'Çıkış yap', icon: I.logout, danger: true, onSelect: () => void logout() }]}
          />
        </div>
      </aside>

      {/* Mobil üst çubuk */}
      <header className="pt-safe sticky top-0 z-30 border-b border-line bg-[var(--glass)] backdrop-blur-xl lg:hidden">
        <div className="flex h-14 items-center justify-between px-4">
          <Brand />
          <div className="flex items-center gap-1">
            <button type="button" aria-label="Ara" onClick={() => setCmd(true)} className="flex h-10 w-10 items-center justify-center rounded-full text-ink-2 hover:bg-surface-2"><Icon icon={I.search} size={21} /></button>
            <button type="button" aria-label="Profil" onClick={() => nav('/profil')} className="ml-1"><Logo name={user?.name ?? '?'} light={user?.avatarUrl} size={32} /></button>
          </div>
        </div>
      </header>

      <main className="lg:pl-[264px]">
        <motion.div key={loc.pathname} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2, ease: [0.32, 0.72, 0, 1] }}
          className="mx-auto w-full max-w-[1180px] px-4 pb-36 pt-5 sm:px-6 lg:px-10 lg:pb-16 lg:pt-10">
          <Outlet />
        </motion.div>
      </main>

      {/* Mobil alt sekmeler */}
      <nav className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-line bg-[var(--glass)] backdrop-blur-xl lg:hidden" aria-label="Sekmeler">
        <div className="grid h-[62px] grid-cols-5">
          {TABS.filter((t) => can(t.perm)).slice(0, 4).map((t) => (
            <NavLink key={t.to} to={t.to} end={t.to === '/'} className={() => cn('flex flex-col items-center justify-center gap-1 text-[11px] font-semibold', isActive(t.to) ? 'text-accent-text' : 'text-ink-3')}>
              <Icon icon={t.icon} size={23} stroke={isActive(t.to) ? 2 : 1.7} />{t.label}
            </NavLink>
          ))}
          <button type="button" onClick={() => setMore(true)} className={cn('relative flex flex-col items-center justify-center gap-1 text-[11px] font-semibold', more ? 'text-accent-text' : 'text-ink-3')}>
            <Icon icon={I.menu} size={23} />Menü
            {!!incidents.data && <span className="absolute right-[26%] top-2 h-2 w-2 rounded-full bg-down" />}
          </button>
        </div>
      </nav>

      <Sheet open={more} onOpenChange={setMore} title="Menü">
        <div className="flex flex-col gap-5">
          {groups.map((g, gi) => (
            <div key={gi} className="flex flex-col gap-2">
              {g.label && <div className="px-1 text-[13px] font-semibold text-ink-3">{g.label}</div>}
              <div className="overflow-hidden rounded-[var(--radius-group)] bg-surface-2 divide-y divide-line">
                {g.items.map((i) => (
                  <NavLink key={i.to} to={i.to} className="flex items-center gap-3 px-4 h-14">
                    <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-accent text-white"><Icon icon={i.icon} size={18} /></span>
                    <span className="flex-1 text-[15px] font-semibold">{i.label}</span>
                    {i.to === '/bildirimler' && !!incidents.data && <span className="rounded-full bg-down px-2 text-[12px] font-bold text-white">{incidents.data}</span>}
                    <Icon icon={I.right} size={18} className="text-ink-3" />
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
          <div className="flex justify-center"><ThemeSwitch /></div>
          <button type="button" onClick={() => void logout()} className="h-12 rounded-full bg-down-soft text-[15px] font-semibold text-down">Çıkış yap</button>
        </div>
      </Sheet>

      <CommandPalette open={cmd} onOpenChange={setCmd} />
    </div>
  );
}
