import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Dialog } from 'radix-ui';
import { AnimatePresence, motion } from 'motion/react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { useCan } from '../lib/session';
import { Icon, I, type IconData } from '../ui/icons';
import { Kbd, Logo, cn } from '../ui/core';
import { NAV } from './nav';

interface Hit { id: string; title: string; sub?: string; to: string; icon?: IconData; logo?: { name: string; light?: string | null; dark?: string | null; color?: string | null } }

/** Komut paleti (⌘K / Ctrl+K): sayfalar, pariteler, sağlayıcılar, projeler, kullanıcılar. */
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const nav = useNavigate();
  const can = useCan();
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setQ(''); setSel(0); } }, [open]);
  const term = q.trim();
  const search = useQuery({ queryKey: ['search', term], queryFn: () => get('/api/search', { q: term }), enabled: open && term.length >= 1, staleTime: 10_000 });

  const hits = useMemo<Hit[]>(() => {
    const t = term.toLocaleLowerCase('tr-TR');
    const pages: Hit[] = NAV.flatMap((g) => g.items).filter((i) => can(i.perm) && (!t || i.label.toLocaleLowerCase('tr-TR').includes(t) || (i.desc ?? '').toLocaleLowerCase('tr-TR').includes(t)))
      .map((i) => ({ id: `p${i.to}`, title: i.label, sub: i.desc, to: i.to, icon: i.icon }));
    const extra: Hit[] = !t || 'profil'.includes(t) ? [{ id: 'profile', title: 'Profilim', sub: 'Şifre, iki adımlı doğrulama, oturumlar', to: '/profil', icon: I.user }] : [];
    const d = search.data;
    const out: Hit[] = [];
    if (d && t) {
      for (const s of d.symbols ?? []) out.push({ id: `s${s.id}`, title: s.code, sub: s.name, to: `/pariteler/${s.id}`, logo: { name: s.code, light: s.logo_light, dark: s.logo_dark, color: s.color } });
      for (const p of d.providers ?? []) out.push({ id: `pr${p.id}`, title: p.name, sub: 'Sağlayıcı', to: `/saglayicilar/${p.id}`, logo: { name: p.name, light: p.logo_light, dark: p.logo_dark } });
      for (const p of d.projects ?? []) out.push({ id: `pj${p.id}`, title: p.name, sub: 'Proje', to: `/projeler/${p.id}`, logo: { name: p.name, light: p.logo_light, dark: p.logo_dark, color: p.color } });
      for (const u of d.users ?? []) out.push({ id: `u${u.id}`, title: u.name, sub: u.email, to: `/kullanicilar?u=${u.id}`, icon: I.user });
    }
    return [...out, ...pages, ...extra].slice(0, 30);
  }, [term, search.data, can]);

  useEffect(() => { setSel(0); }, [term]);
  const go = (h: Hit) => { onOpenChange(false); nav(h.to); };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount><motion.div className="fixed inset-0 z-[70] bg-[var(--overlay)]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} /></Dialog.Overlay>
            <Dialog.Content asChild forceMount onOpenAutoFocus={(e) => { e.preventDefault(); inputRef.current?.focus(); }}>
              <motion.div className="fixed left-1/2 top-[10vh] z-[71] w-[calc(100vw-24px)] max-w-[620px] overflow-hidden rounded-[24px] bg-elevated shadow-[var(--shadow-pop)] outline-none"
                initial={{ opacity: 0, y: -8, x: '-50%', scale: 0.98 }} animate={{ opacity: 1, y: 0, x: '-50%', scale: 1 }} exit={{ opacity: 0, y: -6, x: '-50%', scale: 0.98 }} transition={{ type: 'spring', stiffness: 600, damping: 40 }}>
                <Dialog.Title className="sr-only">Hızlı arama</Dialog.Title>
                <Dialog.Description className="sr-only">Sayfa, parite, sağlayıcı veya proje arayın</Dialog.Description>
                <div className="flex items-center gap-3 border-b border-line px-4">
                  <Icon icon={I.search} size={20} className="text-ink-3" />
                  <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Parite, sağlayıcı, proje veya sayfa ara…" className="h-14 flex-1 bg-transparent text-[16px] outline-none placeholder:text-ink-3"
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(hits.length - 1, s + 1)); }
                      else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
                      else if (e.key === 'Enter' && hits[sel]) { e.preventDefault(); go(hits[sel]); }
                    }} />
                  <Kbd>esc</Kbd>
                </div>
                <div className="max-h-[60vh] overflow-y-auto p-2" role="listbox">
                  {!hits.length && <div className="px-4 py-10 text-center text-[14px] text-ink-3">{search.isFetching ? 'Aranıyor…' : 'Sonuç yok'}</div>}
                  {hits.map((h, i) => (
                    <button key={h.id} type="button" role="option" aria-selected={i === sel} onMouseEnter={() => setSel(i)} onClick={() => go(h)}
                      className={cn('flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left', i === sel && 'bg-surface-2')}>
                      {h.logo ? <Logo name={h.logo.name} light={h.logo.light} dark={h.logo.dark} color={h.logo.color} size={32} /> :
                        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-2 text-ink-2"><Icon icon={h.icon ?? I.right} size={17} /></span>}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14.5px] font-semibold">{h.title}</div>
                        {h.sub && <div className="truncate text-[12.5px] text-ink-2">{h.sub}</div>}
                      </div>
                      {i === sel && <Kbd>↵</Kbd>}
                    </button>
                  ))}
                </div>
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
