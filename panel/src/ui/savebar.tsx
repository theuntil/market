import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useBlocker } from 'react-router';
import { toast } from 'sonner';
import { Button } from './core';
import { Icon, I } from './icons';
import { useConfirm } from './sheet';
import { ApiError } from '../lib/api';

/**
 * Ortak "kaydedilmemiş değişiklikler" sistemi. Her düzenleme formu useForm ile durumunu bildirir;
 * altta tek bir kaydet çubuğu görünür. Kaydetmeden sayfadan çıkmak istenirse onay sorulur. Ctrl/⌘+S kaydeder.
 */
interface Entry { dirty: boolean; saving: boolean; save: () => Promise<boolean>; reset: () => void; label?: string; order: number }
interface Ctx { set: (id: string, e: Entry | null) => void }
const SaveCtx = createContext<Ctx>({ set: () => {} });

let counter = 0;

export function SaveBarHost({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const set = useCallback((id: string, e: Entry | null) => {
    setEntries((prev) => {
      const next = { ...prev };
      if (e) next[id] = e; else delete next[id];
      return next;
    });
  }, []);
  const dirty = Object.values(entries).filter((e) => e.dirty).sort((a, b) => b.order - a.order);
  const active = dirty[0];
  const saving = dirty.some((e) => e.saving);
  const confirm = useConfirm();
  const saveAll = useCallback(async () => { for (const e of dirty) { const ok = await e.save(); if (!ok) return false; } return true; }, [dirty]);
  const resetAll = () => dirty.forEach((e) => e.reset());

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's' && dirty.length) { ev.preventDefault(); void saveAll(); }
    };
    const onUnload = (ev: BeforeUnloadEvent) => { if (dirty.length) { ev.preventDefault(); ev.returnValue = ''; } };
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onUnload);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('beforeunload', onUnload); };
  }, [dirty, saveAll]);

  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty.length > 0 && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    void confirm({ title: 'Kaydedilmemiş değişiklikler var', message: 'Bu sayfadan çıkarsanız yaptığınız değişiklikler kaybolur.', confirmText: 'Kaydetmeden çık', cancelText: 'Sayfada kal', danger: true })
      .then((leave) => { if (leave) { resetAll(); blocker.proceed?.(); } else blocker.reset?.(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocker.state]);

  return (
    <SaveCtx.Provider value={useMemo(() => ({ set }), [set])}>
      {children}
      <AnimatePresence>
        {active && (
          <motion.div
            role="region"
            aria-label="Kaydedilmemiş değişiklikler"
            className="fixed inset-x-0 bottom-[calc(76px+env(safe-area-inset-bottom))] lg:bottom-6 z-[55] flex justify-center px-3 pointer-events-none"
            initial={{ y: 40, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 40, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 520, damping: 38 }}
          >
            <div className="pointer-events-auto flex w-full max-w-[560px] items-center gap-3 rounded-full bg-ink py-2 pl-5 pr-2 text-bg shadow-[0_12px_40px_rgba(0,0,0,0.28)]">
              <Icon icon={I.edit} size={18} className="shrink-0 opacity-70" />
              <span className="flex-1 truncate text-[14px] font-semibold">{active.label ?? 'Kaydedilmemiş değişiklikler'}{dirty.length > 1 ? ` (${dirty.length})` : ''}</span>
              <button type="button" onClick={resetAll} disabled={saving} className="h-9 rounded-full px-4 text-[14px] font-semibold opacity-80 hover:opacity-100 disabled:opacity-40">Vazgeç</button>
              <Button size="md" loading={saving} onClick={() => void saveAll()} className="!bg-accent !text-on-accent">Kaydet</Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </SaveCtx.Provider>
  );
}

const stable = (v: unknown) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

export interface FormApi<T> {
  values: T;
  set: (patch: Partial<T>) => void;
  setField: <K extends keyof T>(k: K, v: T[K]) => void;
  dirty: boolean;
  saving: boolean;
  errors: Record<string, string>;
  reset: () => void;
  save: () => Promise<boolean>;
  error: (k: string) => string | undefined;
}

export function useForm<T extends Record<string, any>>(initial: T | undefined, onSave: (values: T, base: T) => Promise<unknown>, opts: { label?: string; successMessage?: string; enabled?: boolean } = {}): FormApi<T> {
  const ctx = useContext(SaveCtx);
  const idRef = useRef(`f${++counter}`);
  const orderRef = useRef(counter);
  const [base, setBase] = useState<T | undefined>(initial);
  const [values, setValues] = useState<T>((initial ?? {}) as T);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const dirty = !!base && opts.enabled !== false && stable(values) !== stable(base);

  const valuesRef = useRef(values);
  valuesRef.current = values;
  const baseRef = useRef(base);
  baseRef.current = base;

  // Sunucudan yeni veri gelince: değişiklik yoksa formu güncelle (kullanıcının düzenlemesi korunur)
  useEffect(() => {
    if (!initial) return;
    const prevBase = baseRef.current;
    if (!prevBase || stable(valuesRef.current) === stable(prevBase)) setValues(initial);
    setBase(initial);
  }, [stable(initial)]); // eslint-disable-line react-hooks/exhaustive-deps

  const reset = useCallback(() => { if (base) setValues(base); setErrors({}); }, [base]);

  const save = useCallback(async () => {
    setSaving(true);
    setErrors({});
    try {
      const v = valuesRef.current;
      await onSave(v, baseRef.current as T);
      setBase(v);
      toast.success(opts.successMessage ?? 'Değişiklikler kaydedildi');
      return true;
    } catch (e) {
      const err = e as ApiError;
      if (err.code === 'SUDO_CANCELLED') return false;
      if (err.fields) setErrors(err.fields);
      toast.error(err.message || 'Kaydedilemedi');
      return false;
    } finally { setSaving(false); }
  }, [onSave, opts.successMessage]);

  useEffect(() => {
    ctx.set(idRef.current, { dirty, saving, save, reset, label: opts.label, order: orderRef.current });
  }, [dirty, saving, save, reset, opts.label, ctx]);
  useEffect(() => () => ctx.set(idRef.current, null), [ctx]);

  return {
    values,
    set: (patch) => setValues((v) => ({ ...v, ...patch })),
    setField: (k, v) => setValues((prev) => ({ ...prev, [k]: v })),
    dirty, saving, errors, reset, save,
    error: (k) => errors[k],
  };
}
