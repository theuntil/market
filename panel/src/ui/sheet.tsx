import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Dialog } from 'radix-ui';
import { AnimatePresence, motion, useDragControls } from 'motion/react';
import { Button, Field, TextInput, cn, CopyField } from './core';
import { Icon, I } from './icons';
import { post, setSudoPrompt, ApiError } from '../lib/api';

export function useIsDesktop() {
  const [d, setD] = useState(() => matchMedia('(min-width: 640px)').matches);
  useEffect(() => {
    const mq = matchMedia('(min-width: 640px)');
    const on = () => setD(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return d;
}

interface SheetProps {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Kaydedilmemiş içerik varsa dışarı tıklayınca kapanmasın */
  dismissable?: boolean;
}

const widths = { sm: 'sm:max-w-[420px]', md: 'sm:max-w-[560px]', lg: 'sm:max-w-[760px]', xl: 'sm:max-w-[1000px]' };

/**
 * Ortak açılır pencere. Masaüstünde ortada iletişim kutusu, mobilde alttan açılan sayfa (sürükleyerek kapanır).
 * Tüm ekleme/düzenleme akışları bunu kullanır; davranış her yerde aynıdır.
 */
export function Sheet({ open, onOpenChange, title, description, children, footer, size = 'md', dismissable = true }: SheetProps) {
  const desktop = useIsDesktop();
  const drag = useDragControls();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div className="fixed inset-0 z-[60] bg-[var(--overlay)]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} />
            </Dialog.Overlay>
            <Dialog.Content
              asChild
              forceMount
              onPointerDownOutside={(e) => { if (!dismissable) e.preventDefault(); }}
              onInteractOutside={(e) => { if (!dismissable) e.preventDefault(); }}
              aria-describedby={description ? undefined : undefined}
            >
              {desktop ? (
                <motion.div
                  className={cn('fixed left-1/2 top-1/2 z-[61] flex max-h-[min(88vh,900px)] w-[calc(100vw-32px)] flex-col rounded-[var(--radius-sheet)] bg-surface shadow-[var(--shadow-pop)] outline-none', widths[size])}
                  initial={{ opacity: 0, scale: 0.96, x: '-50%', y: '-48%' }}
                  animate={{ opacity: 1, scale: 1, x: '-50%', y: '-50%' }}
                  exit={{ opacity: 0, scale: 0.97, x: '-50%', y: '-49%' }}
                  transition={{ type: 'spring', stiffness: 520, damping: 40, mass: 0.8 }}
                >
                  <SheetHeader title={title} description={description} />
                  <div className="flex-1 overflow-y-auto px-6 pb-6">{children}</div>
                  {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-6 py-4">{footer}</div>}
                </motion.div>
              ) : (
                <motion.div
                  className="fixed inset-x-0 bottom-0 z-[61] flex max-h-[94dvh] flex-col rounded-t-[var(--radius-sheet)] bg-surface shadow-[var(--shadow-sheet)] outline-none"
                  initial={{ y: '100%' }}
                  animate={{ y: 0 }}
                  exit={{ y: '100%' }}
                  transition={{ type: 'spring', stiffness: 420, damping: 42 }}
                  drag="y"
                  dragControls={drag}
                  dragListener={false}
                  dragConstraints={{ top: 0, bottom: 0 }}
                  dragElastic={{ top: 0, bottom: 0.6 }}
                  onDragEnd={(_, info) => { if (info.offset.y > 120 || info.velocity.y > 600) onOpenChange(false); }}
                >
                  <div className="flex justify-center pt-2.5 pb-1 cursor-grab touch-none" onPointerDown={(e) => drag.start(e)}>
                    <span className="h-1.5 w-10 rounded-full bg-line-strong" />
                  </div>
                  <SheetHeader title={title} description={description} onDragStart={(e) => drag.start(e)} />
                  <div className="flex-1 overflow-y-auto overscroll-contain px-5 pb-5">{children}</div>
                  {footer && <div className="flex flex-col-reverse gap-2 border-t border-line px-5 py-3.5 pb-safe [&>button]:w-full">{footer}</div>}
                </motion.div>
              )}
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}

function SheetHeader({ title, description, onDragStart }: { title: ReactNode; description?: ReactNode; onDragStart?: (e: React.PointerEvent) => void }) {
  return (
    <div className="flex items-start gap-3 px-6 pt-5 pb-4 sm:px-6" onPointerDown={onDragStart}>
      <div className="min-w-0 flex-1">
        <Dialog.Title className="text-[20px] font-extrabold tracking-[-0.015em] leading-tight">{title}</Dialog.Title>
        {description ? <Dialog.Description className="mt-1 text-[14px] text-ink-2 leading-snug">{description}</Dialog.Description> : <Dialog.Description className="sr-only">{typeof title === 'string' ? title : 'Pencere'}</Dialog.Description>}
      </div>
      <Dialog.Close asChild>
        <button type="button" aria-label="Kapat" className="-mr-2 -mt-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-2 text-ink-2 hover:text-ink"><Icon icon={I.close} size={18} /></button>
      </Dialog.Close>
    </div>
  );
}

// ---- Onay penceresi ----------------------------------------------------------------
interface ConfirmOpts { title: string; message?: ReactNode; confirmText?: string; cancelText?: string; danger?: boolean; typeToConfirm?: string }
type ConfirmFn = (o: ConfirmOpts) => Promise<boolean>;
const ConfirmCtx = createContext<ConfirmFn>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);

export function DialogHosts({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOpts | null>(null);
  const [typed, setTyped] = useState('');
  const resolver = useRef<(v: boolean) => void>(() => {});
  const confirm = useCallback<ConfirmFn>((o) => new Promise((res) => { resolver.current = res; setTyped(''); setOpts(o); }), []);
  const close = (v: boolean) => { resolver.current(v); setOpts(null); };

  // Sudo (şifreyi tekrar girme) penceresi: API 403 SUDO_REQUIRED döndüğünde açılır, başarıyla istek tekrarlanır
  const [sudoOpen, setSudoOpen] = useState(false);
  const [pw, setPw] = useState('');
  const [sudoErr, setSudoErr] = useState<string | null>(null);
  const [sudoBusy, setSudoBusy] = useState(false);
  const sudoResolver = useRef<(v: boolean) => void>(() => {});
  useEffect(() => {
    setSudoPrompt(() => new Promise<boolean>((res) => { sudoResolver.current = res; setPw(''); setSudoErr(null); setSudoOpen(true); }));
  }, []);
  const submitSudo = async () => {
    setSudoBusy(true);
    setSudoErr(null);
    try {
      await post('/api/auth/sudo', { password: pw });
      setSudoOpen(false);
      sudoResolver.current(true);
    } catch (e) { setSudoErr((e as ApiError).message); }
    finally { setSudoBusy(false); }
  };

  const typedOk = !opts?.typeToConfirm || typed.trim() === opts.typeToConfirm;
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      <Sheet open={!!opts} onOpenChange={(v) => !v && close(false)} title={opts?.title ?? ''} size="sm"
        footer={<>
          <Button variant="secondary" onClick={() => close(false)}>{opts?.cancelText ?? 'Vazgeç'}</Button>
          <Button variant={opts?.danger ? 'danger' : 'primary'} disabled={!typedOk} onClick={() => close(true)}>{opts?.confirmText ?? 'Onayla'}</Button>
        </>}>
        {opts?.message && <div className="text-[15px] leading-relaxed text-ink-2">{opts.message}</div>}
        {opts?.typeToConfirm && (
          <Field className="mt-4" label={<>Onaylamak için <b className="text-ink">{opts.typeToConfirm}</b> yazın</>}>
            <TextInput value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
          </Field>
        )}
      </Sheet>
      <Sheet open={sudoOpen} onOpenChange={(v) => { if (!v) { setSudoOpen(false); sudoResolver.current(false); } }} title="Şifrenizi doğrulayın" description="Bu hassas bir işlem. Devam etmek için şifrenizi girin; 15 dakika boyunca tekrar sorulmaz." size="sm"
        footer={<>
          <Button variant="secondary" onClick={() => { setSudoOpen(false); sudoResolver.current(false); }}>Vazgeç</Button>
          <Button loading={sudoBusy} disabled={!pw} onClick={submitSudo}>Doğrula</Button>
        </>}>
        <form onSubmit={(e) => { e.preventDefault(); void submitSudo(); }}>
          <Field label="Şifre" error={sudoErr}>
            <TextInput type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
          </Field>
        </form>
      </Sheet>
    </ConfirmCtx.Provider>
  );
}

/** Yeni üretilen gizli değeri (API anahtarı, belirteç) bir kez gösteren pencere. */
export function SecretReveal({ open, onClose, title, secret, note }: { open: boolean; onClose: () => void; title: string; secret: string | null; note?: ReactNode }) {
  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title={title} size="md" dismissable={false} footer={<Button onClick={onClose}>Kopyaladım, kapat</Button>}>
      <div className="flex flex-col gap-4">
        <div className="flex gap-3 rounded-2xl bg-warn-soft p-4 text-[14px] leading-relaxed">
          <Icon icon={I.warn} size={20} className="shrink-0 text-warn mt-0.5" />
          <div><b>Bu değer yalnızca bir kez gösterilir.</b> Şimdi kopyalayıp güvenli bir yere kaydedin; daha sonra panelden tekrar görüntülenemez.</div>
        </div>
        {secret && <CopyField value={secret} label="Kopyala" />}
        {note && <div className="text-[13.5px] leading-relaxed text-ink-2">{note}</div>}
      </div>
    </Sheet>
  );
}
