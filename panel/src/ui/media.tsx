import { useEffect, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button, Field, TextInput, cn, Logo } from './core';
import { Icon, I } from './icons';
import { Sheet } from './sheet';
import { post, upload, ApiError } from '../lib/api';

/** Ortak görsel yükleme penceresi: sürükle-bırak, dosya seç, adresten içe aktar. */
export function UploadSheet({ open, onClose, onUploaded, title = 'Görsel yükle', dark }: { open: boolean; onClose: () => void; onUploaded: (url: string) => void; title?: string; dark?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [url, setUrl] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setUrl(''); setPreview(null); } }, [open]);

  const handleFile = async (f: File | undefined | null) => {
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) return toast.error('Dosya çok büyük (en fazla 10 MB)');
    setBusy(true);
    setPreview(URL.createObjectURL(f));
    try {
      const r = await upload(f);
      onUploaded(r.url);
      toast.success('Görsel yüklendi');
      onClose();
    } catch (e) { toast.error((e as ApiError).message); setPreview(null); }
    finally { setBusy(false); }
  };

  const importUrl = async () => {
    setBusy(true);
    try {
      const r = await post<{ url: string }>('/api/uploads/from-url', { url });
      onUploaded(r.url);
      toast.success('Görsel içe aktarıldı');
      onClose();
    } catch (e) { toast.error((e as ApiError).message); }
    finally { setBusy(false); }
  };

  return (
    <Sheet open={open} onOpenChange={(v) => !v && onClose()} title={title} description="PNG, JPG, WEBP, GIF, AVIF veya SVG. Raster görseller 512 piksele küçültülüp WEBP'ye çevrilir." size="md">
      <div className="flex flex-col gap-5">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); void handleFile(e.dataTransfer.files?.[0]); }}
          className={cn('flex h-48 flex-col items-center justify-center gap-3 rounded-[22px] border-2 border-dashed transition-colors',
            over ? 'border-accent bg-accent-soft' : 'border-line-strong hover:border-accent', dark ? 'bg-black text-white' : 'bg-surface-2')}
        >
          {preview ? <img src={preview} alt="" className="h-24 w-24 object-contain" /> : <Icon icon={I.upload} size={30} className={dark ? 'text-white/70' : 'text-ink-2'} />}
          <div className="text-[15px] font-semibold">{busy ? 'Yükleniyor…' : 'Dosyayı buraya bırakın veya seçin'}</div>
          <div className={cn('text-[13px]', dark ? 'text-white/60' : 'text-ink-3')}>{dark ? 'Koyu tema önizlemesi' : 'Açık tema önizlemesi'}</div>
        </button>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/avif" className="hidden" onChange={(e) => void handleFile(e.target.files?.[0])} />
        <Field label="Veya adresten içe aktar" hint="Görsel indirilip kendi depolamanıza kopyalanır.">
          <div className="flex gap-2">
            <TextInput value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://site.com/logo.svg" className="flex-1" />
            <Button variant="secondary" loading={busy && !!url} disabled={!/^https?:\/\//.test(url)} onClick={importUrl}>Aktar</Button>
          </div>
        </Field>
      </div>
    </Sheet>
  );
}

/** Açık ve koyu tema logosu çifti. */
export function LogoPair({ name, light, dark, color, onChange }: { name: string; light: string | null | undefined; dark: string | null | undefined; color?: string | null; onChange: (light: string | null, dark: string | null) => void }) {
  const [which, setWhich] = useState<'light' | 'dark' | null>(null);
  const tile = (variant: 'light' | 'dark') => {
    const src = variant === 'light' ? light : dark;
    return (
      <div className="flex flex-1 flex-col gap-2">
        <button type="button" onClick={() => setWhich(variant)} className={cn('group relative flex h-28 items-center justify-center rounded-[20px] border border-line transition hover:border-accent', variant === 'light' ? 'bg-white' : 'bg-black')}>
          {src ? <img src={src} alt="" className="h-16 w-16 object-contain" /> : variant === 'dark' && light ? <img src={light} alt="" className="h-16 w-16 object-contain opacity-40" /> : <Logo name={name || '?'} color={color} size={56} />}
          <span className={cn('absolute bottom-2 right-2 flex h-7 items-center gap-1 rounded-full px-2.5 text-[12px] font-semibold opacity-0 transition group-hover:opacity-100', variant === 'light' ? 'bg-black/80 text-white' : 'bg-white/90 text-black')}><Icon icon={I.upload} size={13} /> Değiştir</span>
        </button>
        <div className="flex items-center justify-between px-1">
          <span className="text-[13px] font-semibold text-ink-2">{variant === 'light' ? 'Açık tema' : 'Koyu tema'}</span>
          {src && <button type="button" className="text-[13px] font-semibold text-down" onClick={() => onChange(variant === 'light' ? null : light ?? null, variant === 'dark' ? null : dark ?? null)}>Kaldır</button>}
        </div>
      </div>
    );
  };
  return (
    <>
      <div className="flex gap-3">{tile('light')}{tile('dark')}</div>
      <p className="mt-2 px-1 text-[12.5px] text-ink-3">Koyu tema logosu boşsa açık tema logosu kullanılır.</p>
      <UploadSheet open={!!which} dark={which === 'dark'} title={which === 'dark' ? 'Koyu tema logosu' : 'Açık tema logosu'} onClose={() => setWhich(null)}
        onUploaded={(url) => onChange(which === 'light' ? url : light ?? null, which === 'dark' ? url : dark ?? null)} />
    </>
  );
}

/** Tek görsel (profil fotoğrafı vb.) */
export function ImageField({ value, onChange, name, round = true }: { value: string | null | undefined; onChange: (v: string | null) => void; name: string; round?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-center gap-4">
      {value ? <img src={value} alt="" className={cn('h-16 w-16 object-cover bg-surface-2', round ? 'rounded-full' : 'rounded-2xl')} /> : <Logo name={name} size={64} />}
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" icon={I.upload} onClick={() => setOpen(true)}>Yükle</Button>
        {value && <Button variant="plain" size="sm" onClick={() => onChange(null)}>Kaldır</Button>}
      </div>
      <UploadSheet open={open} onClose={() => setOpen(false)} onUploaded={(u) => onChange(u)} />
    </div>
  );
}

/** Değişince yeşil/kırmızı yanıp sönen fiyat (panelin canlı vurgusu). */
export function Price({ value, precision = 2, className, children }: { value: number | null | undefined; precision?: number; className?: string; children?: ReactNode }) {
  const prev = useRef<number | null | undefined>(value);
  const [flash, setFlash] = useState<'' | 'flash-up' | 'flash-down'>('');
  const [k, setK] = useState(0);
  useEffect(() => {
    if (prev.current != null && value != null && value !== prev.current) {
      setFlash(value > prev.current ? 'flash-up' : 'flash-down');
      setK((x) => x + 1);
    }
    prev.current = value;
  }, [value]);
  const text = value == null ? '—' : new Intl.NumberFormat('tr-TR', { minimumFractionDigits: precision, maximumFractionDigits: precision }).format(value);
  return <span key={k} className={cn('tabular rounded-md px-1 -mx-1', flash, className)}>{children ?? text}</span>;
}

export function Change({ pct, className }: { pct: number | null | undefined; className?: string }) {
  if (pct == null || !Number.isFinite(pct)) return <span className={cn('tabular text-ink-3', className)}>—</span>;
  const up = pct > 0, down = pct < 0;
  return (
    <span className={cn('tabular inline-flex items-center gap-0.5 font-semibold', up && 'text-up', down && 'text-down', !up && !down && 'text-ink-2', className)}>
      {up ? <Icon icon={I.up} size={13} stroke={2.4} /> : down ? <Icon icon={I.down} size={13} stroke={2.4} /> : null}
      %{new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(pct))}
    </span>
  );
}
