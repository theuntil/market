import { forwardRef, isValidElement, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { Link, useNavigate } from 'react-router';
import { Select as RSelect, Switch as RSwitch, Tooltip as RTooltip, DropdownMenu } from 'radix-ui';
import { motion } from 'motion/react';
import { toast } from 'sonner';
import { Icon, I, type IconData } from './icons';
import { hashColor, initials } from '../lib/format';
import { useIsDark } from '../lib/session';

export const cn = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

// ---- Düğmeler ---------------------------------------------------------------------
type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'plain';
type BtnSize = 'sm' | 'md' | 'lg';
interface BtnProps extends ButtonHTMLAttributes<HTMLButtonElement> { variant?: BtnVariant; size?: BtnSize; icon?: IconData; loading?: boolean; full?: boolean }

const btnBase = 'inline-flex items-center justify-center gap-2 font-semibold select-none whitespace-nowrap rounded-full transition-[transform,background-color,opacity] duration-150 active:scale-[0.97] disabled:opacity-45 disabled:pointer-events-none';
const btnVariant: Record<BtnVariant, string> = {
  primary: 'bg-accent text-on-accent hover:brightness-110',
  secondary: 'bg-[var(--field)] text-ink hover:bg-surface-3',
  ghost: 'text-accent-text hover:bg-accent-soft',
  danger: 'bg-down-soft text-down hover:brightness-95',
  plain: 'text-ink-2 hover:text-ink hover:bg-surface-2',
};
const btnSize: Record<BtnSize, string> = { sm: 'h-8 px-3.5 text-[13px]', md: 'h-10 px-4.5 text-[14px]', lg: 'h-12 px-6 text-[15px]' };

export const Button = forwardRef<HTMLButtonElement, BtnProps>(function Button({ variant = 'primary', size = 'md', icon, loading, full, className, children, disabled, ...rest }, ref) {
  return (
    <button ref={ref} type="button" className={cn(btnBase, btnVariant[variant], btnSize[size], full && 'w-full', className)} disabled={disabled || loading} {...rest}>
      {loading ? <Spinner size={size === 'sm' ? 14 : 16} /> : icon ? <Icon icon={icon} size={size === 'sm' ? 16 : 18} /> : null}
      {children}
    </button>
  );
});

export function IconButton({ icon, label, onClick, className, size = 36, tone = 'plain', disabled }: { icon: IconData; label: string; onClick?: () => void; className?: string; size?: number; tone?: 'plain' | 'soft' | 'danger'; disabled?: boolean }) {
  return (
    <Tooltip label={label}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        disabled={disabled}
        style={{ width: size, height: size }}
        className={cn('inline-flex items-center justify-center rounded-full transition active:scale-95 disabled:opacity-40',
          tone === 'plain' && 'text-ink-2 hover:bg-surface-2 hover:text-ink', tone === 'soft' && 'bg-[var(--field)] text-ink hover:bg-surface-3', tone === 'danger' && 'text-down hover:bg-down-soft', className)}
      >
        <Icon icon={icon} size={Math.round(size * 0.52)} />
      </button>
    </Tooltip>
  );
}

export function Spinner({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg className={cn('spin', className)} width={size} height={size} viewBox="0 0 24 24" fill="none" aria-label="Yükleniyor">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Tooltip({ label, children, side = 'top' }: { label: ReactNode; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right' }) {
  return (
    <RTooltip.Root delayDuration={350}>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content side={side} sideOffset={6} className="z-[80] rounded-lg bg-ink px-2.5 py-1.5 text-[12px] font-medium text-bg shadow-lg max-w-[260px]">
          {label}
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
}

// ---- Form alanları ----------------------------------------------------------------
export function Field({ label, hint, error, children, htmlFor, optional, className }: { label?: ReactNode; hint?: ReactNode; error?: string | null; children: ReactNode; htmlFor?: string; optional?: boolean; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      {label && (
        <label htmlFor={htmlFor} className="text-[13px] font-semibold text-ink-2 px-1">
          {label}{optional && <span className="font-normal text-ink-3"> · isteğe bağlı</span>}
        </label>
      )}
      {children}
      {error ? <p className="text-[12.5px] font-medium text-down px-1" role="alert">{error}</p> : hint ? <p className="text-[12.5px] text-ink-3 px-1 leading-snug">{hint}</p> : null}
    </div>
  );
}

const inputCls = 'h-11 w-full rounded-[var(--radius-field)] bg-[var(--field)] px-3.5 text-[15px] text-ink placeholder:text-ink-3 outline-none border border-transparent focus:border-accent focus:bg-surface transition-colors disabled:opacity-60';

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean; leading?: IconData; mono?: boolean }>(function TextInput({ className, invalid, leading, mono, ...rest }, ref) {
  if (leading) {
    return (
      <div className="relative">
        <Icon icon={leading} size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-3 pointer-events-none" />
        <input ref={ref} className={cn(inputCls, 'pl-10', invalid && 'border-down', mono && 'font-mono text-[13.5px]', className)} {...rest} />
      </div>
    );
  }
  return <input ref={ref} className={cn(inputCls, invalid && 'border-down', mono && 'font-mono text-[13.5px]', className)} {...rest} />;
});

export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean; mono?: boolean }>(function TextArea({ className, invalid, mono, ...rest }, ref) {
  return <textarea ref={ref} className={cn(inputCls, 'h-auto min-h-[96px] py-2.5 leading-relaxed resize-y', invalid && 'border-down', mono && 'font-mono text-[13px]', className)} {...rest} />;
});

export function NumberInput({ value, onChange, min, max, step, suffix, placeholder, disabled, className }: { value: number | null | undefined; onChange: (v: number | null) => void; min?: number; max?: number; step?: number; suffix?: string; placeholder?: string; disabled?: boolean; className?: string }) {
  const [text, setText] = useState(value == null ? '' : String(value));
  useEffect(() => { setText(value == null ? '' : String(value)); }, [value]);
  return (
    <div className={cn('relative', className)}>
      <input
        inputMode="decimal"
        className={cn(inputCls, 'tabular', suffix && 'pr-14')}
        value={text}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => {
          const t = e.target.value.replace(',', '.');
          if (!/^-?\d*\.?\d*$/.test(t)) return;
          setText(t);
          if (t === '' || t === '-') return onChange(null);
          let n = Number(t);
          if (!Number.isFinite(n)) return;
          if (max != null && n > max) n = max;
          onChange(n);
        }}
        onBlur={() => { if (value != null && min != null && value < min) onChange(min); }}
        step={step}
      />
      {suffix && <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[13px] text-ink-3 pointer-events-none">{suffix}</span>}
    </div>
  );
}

/** Gizli alan: kayıtlı değer gösterilmez, yalnızca değiştirilebilir. */
export function SecretInput({ hint, value, onChange, placeholder, set }: { hint?: string; set?: boolean; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [editing, setEditing] = useState(!set);
  const [show, setShow] = useState(false);
  useEffect(() => { if (!set) setEditing(true); }, [set]);
  if (!editing) {
    return (
      <div className="flex h-11 items-center justify-between rounded-[var(--radius-field)] bg-[var(--field)] pl-3.5 pr-1.5">
        <span className="flex items-center gap-2 text-[14px] text-ink-2"><Icon icon={I.lock} size={16} /> Kayıtlı <span className="font-mono text-[13px]">{hint}</span></span>
        <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Değiştir</Button>
      </div>
    );
  }
  return (
    <div className="relative">
      <input type={show ? 'text' : 'password'} autoComplete="new-password" spellCheck={false} className={cn(inputCls, 'pr-20 font-mono text-[13.5px]')} value={value} placeholder={placeholder ?? (set ? 'Yeni değer (boş bırakılırsa değişmez)' : '')} onChange={(e) => onChange(e.target.value)} />
      <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex">
        <IconButton icon={show ? I.eyeOff : I.eye} label={show ? 'Gizle' : 'Göster'} size={32} onClick={() => setShow(!show)} />
        {set && <IconButton icon={I.close} label="Vazgeç" size={32} onClick={() => { onChange(''); setEditing(false); }} />}
      </div>
    </div>
  );
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <RSwitch.Root
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      aria-label={label}
      className="relative h-[31px] w-[51px] shrink-0 rounded-full bg-surface-3 transition-colors duration-200 data-[state=checked]:bg-[var(--switch-on)] disabled:opacity-45"
    >
      <RSwitch.Thumb className="block h-[27px] w-[27px] translate-x-[2px] rounded-full bg-white shadow-[0_3px_8px_rgba(0,0,0,0.15),0_1px_1px_rgba(0,0,0,0.16)] transition-transform duration-200 ease-[var(--ease-ios)] data-[state=checked]:translate-x-[22px]" />
    </RSwitch.Root>
  );
}

export interface Option<T extends string = string> { value: T; label: ReactNode; hint?: string; icon?: IconData }

export function Select<T extends string>({ value, onChange, options, placeholder = 'Seçin', disabled, className }: { value: T | '' | null | undefined; onChange: (v: T) => void; options: Option<T>[]; placeholder?: string; disabled?: boolean; className?: string }) {
  const EMPTY = '__empty__';
  return (
    <RSelect.Root value={value ? value : EMPTY} onValueChange={(v) => v !== EMPTY && onChange(v as T)} disabled={disabled}>
      <RSelect.Trigger className={cn(inputCls, 'flex items-center justify-between gap-2 text-left data-[placeholder]:text-ink-3', className)} aria-label={placeholder}>
        <span className="truncate"><RSelect.Value placeholder={placeholder}>{options.find((o) => o.value === value)?.label ?? placeholder}</RSelect.Value></span>
        <RSelect.Icon><Icon icon={I.down} size={16} className="text-ink-3" /></RSelect.Icon>
      </RSelect.Trigger>
      <RSelect.Portal>
        <RSelect.Content position="popper" sideOffset={6} className="z-[90] max-h-[min(380px,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-2xl bg-elevated p-1.5 shadow-[var(--shadow-pop)] border border-line">
          <RSelect.Viewport>
            <RSelect.Item value={EMPTY} className="hidden"><RSelect.ItemText>{placeholder}</RSelect.ItemText></RSelect.Item>
            {options.map((o) => (
              <RSelect.Item key={o.value} value={o.value} className="relative flex cursor-pointer select-none items-center gap-2.5 rounded-xl py-2.5 pl-3 pr-9 text-[14.5px] outline-none data-[highlighted]:bg-surface-2">
                {o.icon && <Icon icon={o.icon} size={18} className="text-ink-2" />}
                <div className="min-w-0">
                  <RSelect.ItemText>{o.label}</RSelect.ItemText>
                  {o.hint && <div className="text-[12px] text-ink-3 truncate">{o.hint}</div>}
                </div>
                <RSelect.ItemIndicator className="absolute right-3"><Icon icon={I.check} size={16} className="text-accent-text" /></RSelect.ItemIndicator>
              </RSelect.Item>
            ))}
          </RSelect.Viewport>
        </RSelect.Content>
      </RSelect.Portal>
    </RSelect.Root>
  );
}

/** iOS bölümlü seçici (kayan arka plan). */
/**
 * Bölümlü seçim. Varsayılan olarak tek seçimlik bir grup (radiogroup); sayfa sekmeleri için `tabs` verilir.
 * Ok tuşlarıyla seçenekler arasında gezilir.
 */
export function Segmented<T extends string>({ value, onChange, options, size = 'md', className, tabs, label }: { value: T; onChange: (v: T) => void; options: Option<T>[]; size?: 'sm' | 'md'; className?: string; tabs?: boolean; label?: string }) {
  const id = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = options.findIndex((o) => o.value === value);
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step || i < 0) return;
    e.preventDefault();
    const n = (i + step + options.length) % options.length;
    onChange(options[n].value);
    refs.current[n]?.focus();
  };
  return (
    <div role={tabs ? 'tablist' : 'radiogroup'} aria-label={label} onKeyDown={onKey} className={cn('inline-flex rounded-full bg-[var(--track)] p-[3px]', className)}>
      {options.map((o, i) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => { refs.current[i] = el; }}
            role={tabs ? 'tab' : 'radio'}
            {...(tabs ? { 'aria-selected': active } : { 'aria-checked': active })}
            tabIndex={active ? 0 : -1}
            type="button"
            onClick={() => onChange(o.value)}
            className={cn('relative shrink-0 whitespace-nowrap rounded-full font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent', size === 'sm' ? 'h-7 px-3 text-[12.5px]' : 'h-8 px-4 text-[13.5px]', active ? 'text-ink' : 'text-ink-2 hover:text-ink')}
          >
            {active && <motion.span layoutId={`seg-${id}`} className="absolute inset-0 z-0 rounded-full bg-surface shadow-[0_1px_3px_rgba(0,0,0,0.12)] dark:bg-surface-3" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
            {/* Etiketler kayan arka planın üstünde kalır (geçiş sırasında yazı kaybolmaz) */}
            <span className="relative z-[1] flex items-center gap-1.5">{o.icon && <Icon icon={o.icon} size={15} />}{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

// ---- Durum ve rozetler -------------------------------------------------------------
export type Tone = 'good' | 'warn' | 'bad' | 'neutral' | 'info' | 'muted';
const toneCls: Record<Tone, string> = {
  good: 'bg-up-soft text-up', warn: 'bg-warn-soft text-warn', bad: 'bg-down-soft text-down', neutral: 'bg-surface-2 text-ink-2', info: 'bg-accent-soft text-accent-text', muted: 'bg-surface-2 text-ink-3',
};
const dotCls: Record<Tone, string> = { good: 'bg-up', warn: 'bg-warn', bad: 'bg-down', neutral: 'bg-ink-3', info: 'bg-accent', muted: 'bg-ink-3' };

export function Badge({ tone = 'neutral', children, icon, className }: { tone?: Tone; children: ReactNode; icon?: IconData; className?: string }) {
  return <span className={cn('inline-flex items-center gap-1 rounded-full px-2.5 h-6 text-[12px] font-semibold whitespace-nowrap', toneCls[tone], className)}>{icon && <Icon icon={icon} size={13} stroke={2} />}{children}</span>;
}

/** Durum: renk + nokta + metin (renk tek başına anlam taşımaz). */
export function Status({ tone, label, pulse, className }: { tone: Tone; label: ReactNode; pulse?: boolean; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-[13px] font-semibold', tone === 'good' ? 'text-up' : tone === 'bad' ? 'text-down' : tone === 'warn' ? 'text-warn' : tone === 'info' ? 'text-accent-text' : 'text-ink-2', className)}>
      <span className={cn('h-2 w-2 rounded-full', dotCls[tone], pulse && 'pulse-dot')} />
      {label}
    </span>
  );
}

export const SYMBOL_STATUS: Record<string, { tone: Tone; label: string }> = {
  live: { tone: 'good', label: 'Canlı' }, stale: { tone: 'bad', label: 'Veri gelmiyor' }, closed: { tone: 'neutral', label: 'Piyasa kapalı' },
  waiting: { tone: 'warn', label: 'Bekleniyor' }, inactive: { tone: 'muted', label: 'Pasif' },
};

export const PROVIDER_STATE: Record<string, { tone: Tone; label: string }> = {
  running: { tone: 'good', label: 'Çalışıyor' }, connecting: { tone: 'warn', label: 'Bağlanıyor' }, error: { tone: 'bad', label: 'Hata' },
  idle: { tone: 'neutral', label: 'Beklemede' }, stopped: { tone: 'muted', label: 'Durduruldu' }, disabled: { tone: 'muted', label: 'Kapalı' },
};

// ---- Logo / avatar ----------------------------------------------------------------
export function Logo({ name, light, dark, color, size = 40, rounded = 'full', className }: { name: string; light?: string | null; dark?: string | null; color?: string | null; size?: number; rounded?: 'full' | 'xl'; className?: string }) {
  const isDark = useIsDark();
  const src = (isDark ? dark || light : light || dark) || null;
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  const r = rounded === 'full' ? 'rounded-full' : 'rounded-[28%]';
  if (src && !failed) {
    return <img src={src} alt="" width={size} height={size} onError={() => setFailed(true)} className={cn('shrink-0 object-contain bg-surface-2', r, className)} style={{ width: size, height: size }} loading="lazy" />;
  }
  const bg = color || hashColor(name);
  return (
    <span className={cn('inline-flex shrink-0 items-center justify-center font-bold text-white select-none dark:ring-1 dark:ring-inset dark:ring-white/15', r, className)} style={{ width: size, height: size, background: bg, fontSize: Math.max(10, size * 0.36) }} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

// ---- Gruplu liste (iOS ayarlar düzeni) -----------------------------------------------
export function Group({ title, footer, children, action, className, flush }: { title?: ReactNode; footer?: ReactNode; children: ReactNode; action?: ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={cn('flex flex-col gap-2', className)}>
      {(title || action) && (
        <div className="flex items-end justify-between gap-3 px-4">
          {title && <h2 className="text-[15px] font-bold text-ink">{title}</h2>}
          {action}
        </div>
      )}
      <div data-group className={cn('overflow-hidden rounded-[var(--radius-group)] bg-surface', !flush && 'divide-y divide-line [&>*]:border-line')}>{children}</div>
      {footer && <p className="px-4 text-[12.5px] leading-snug text-ink-3">{footer}</p>}
    </section>
  );
}

interface RowProps { title: ReactNode; subtitle?: ReactNode; leading?: ReactNode; trailing?: ReactNode; to?: string; onClick?: () => void; chevron?: boolean; danger?: boolean; className?: string; disabled?: boolean }

export function Row({ title, subtitle, leading, trailing, to, onClick, chevron, danger, className, disabled }: RowProps) {
  const body = (
    <>
      {leading && <div className="shrink-0">{leading}</div>}
      <div className="min-w-0 flex-1">
        <div className={cn('text-[15px] font-semibold leading-tight truncate', danger ? 'text-down' : 'text-ink')}>{title}</div>
        {subtitle && <div className="mt-0.5 text-[13px] leading-snug text-ink-2 truncate">{subtitle}</div>}
      </div>
      {trailing && <div className="shrink-0 flex items-center gap-2 text-[14px] text-ink-2">{trailing}</div>}
      {(chevron ?? !!(to || onClick)) && <Icon icon={I.right} size={18} className="shrink-0 text-ink-3" />}
    </>
  );
  const cls = cn('flex w-full items-center gap-3 px-4 min-h-[60px] py-2.5 text-left', (to || onClick) && !disabled && 'transition-colors hover:bg-surface-2/70 active:bg-surface-2', disabled && 'opacity-50 pointer-events-none', className);
  if (to) return <Link to={to} className={cls}>{body}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={cls}>{body}</button>;
  return <div className={cls}>{body}</div>;
}

/**
 * Ayar satırı: solda başlık + açıklama, sağda kontrol.
 * Geniş kontroller mobilde alta iner; anahtar (Switch) gibi küçük kontroller her ekranda sağda kalır (iOS ayarları gibi).
 */
export function SettingRow({ title, description, children, stack, inline, error }: { title: ReactNode; description?: ReactNode; children: ReactNode; stack?: boolean; inline?: boolean; error?: string | null }) {
  const compact = !stack && (inline ?? (isValidElement(children) && children.type === Switch));
  return (
    <div className={cn('flex gap-3 px-4 py-3.5', stack ? 'flex-col' : compact ? 'flex-row items-center' : 'flex-col sm:flex-row sm:items-center')}>
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-semibold text-ink">{title}</div>
        {description && <div className="mt-0.5 text-[13px] leading-snug text-ink-2">{description}</div>}
        {error && <div className="mt-1 text-[12.5px] font-medium text-down">{error}</div>}
      </div>
      <div className={cn(stack ? 'w-full' : compact ? 'flex shrink-0 justify-end' : 'sm:w-[300px] sm:shrink-0 flex sm:justify-end')}>{children}</div>
    </div>
  );
}

export function Card({ children, className, padded = true }: { children: ReactNode; className?: string; padded?: boolean }) {
  return <div className={cn('rounded-[var(--radius-card)] bg-surface', padded && 'p-5', className)}>{children}</div>;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('skeleton rounded-xl', className)} />;
}

export function SkeletonList({ rows = 5 }: { rows?: number }) {
  return (
    <div className="rounded-[var(--radius-group)] bg-surface divide-y divide-line">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-4 h-[60px]"><Skeleton className="h-9 w-9 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-3.5 w-1/3" /><Skeleton className="h-3 w-1/2" /></div></div>
      ))}
    </div>
  );
}

export function Empty({ icon = I.folder, title, text, action }: { icon?: IconData; title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-[var(--radius-group)] bg-surface px-6 py-14 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-2 text-ink-2"><Icon icon={icon} size={26} /></div>
      <div className="text-[17px] font-bold">{title}</div>
      {text && <p className="max-w-sm text-[14px] text-ink-2 leading-relaxed">{text}</p>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return <Empty icon={I.alert} title="Yüklenemedi" text={(error as Error)?.message ?? 'Bilinmeyen hata'} action={onRetry && <Button variant="secondary" icon={I.refresh} onClick={onRetry}>Tekrar dene</Button>} />;
}

// ---- Sayfa başlığı --------------------------------------------------------------------
export function PageHeader({ title, subtitle, actions, back, leading }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: string; leading?: ReactNode }) {
  const nav = useNavigate();
  return (
    <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {back && (
          <button type="button" onClick={() => (window.history.length > 1 ? nav(-1) : nav(back))} className="mb-2 -ml-1.5 inline-flex items-center gap-1 rounded-full px-1.5 py-1 text-[14px] font-semibold text-accent-text hover:bg-accent-soft">
            <Icon icon={I.left} size={18} /> Geri
          </button>
        )}
        <div className="flex items-center gap-3.5">
          {leading}
          <div className="min-w-0">
            <h1 className="text-[28px] sm:text-[32px] font-extrabold leading-[1.1] tracking-[-0.025em] text-balance">{title}</h1>
            {subtitle && <p className="mt-1.5 text-[14.5px] text-ink-2 leading-snug">{subtitle}</p>}
          </div>
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function StatTile({ label, value, sub, icon, tone }: { label: string; value: ReactNode; sub?: ReactNode; icon?: IconData; tone?: Tone }) {
  return (
    <Card className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2 text-[13px] font-semibold text-ink-2">{icon && <Icon icon={icon} size={17} />}{label}</div>
      <div className={cn('text-[26px] font-extrabold tracking-[-0.02em] tabular leading-none', tone === 'bad' && 'text-down', tone === 'good' && 'text-up', tone === 'warn' && 'text-warn')}>{value}</div>
      {sub && <div className="text-[12.5px] text-ink-3">{sub}</div>}
    </Card>
  );
}

// ---- Kopyala --------------------------------------------------------------------------
export async function copyText(text: string, what = 'Kopyalandı') {
  try { await navigator.clipboard.writeText(text); toast.success(what); }
  catch {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast.success(what); } catch { toast.error('Kopyalanamadı'); }
    ta.remove();
  }
}

export function CopyField({ value, label = 'Kopyala', mono = true }: { value: string; label?: string; mono?: boolean }) {
  return (
    <div className="flex h-11 items-center gap-2 rounded-[var(--radius-field)] bg-[var(--field)] pl-3.5 pr-1.5">
      <span className={cn('flex-1 truncate text-[13.5px]', mono && 'font-mono')}>{value}</span>
      <IconButton icon={I.copy} label={label} size={32} onClick={() => copyText(value)} />
    </div>
  );
}

// ---- Açılır menü ----------------------------------------------------------------------
export interface MenuItem { label: string; icon?: IconData; onSelect: () => void; danger?: boolean; disabled?: boolean }
export function Menu({ items, trigger }: { items: (MenuItem | 'sep')[]; trigger?: ReactNode }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger ?? <button type="button" aria-label="Diğer işlemler" className="inline-flex h-9 w-9 items-center justify-center rounded-full text-ink-2 hover:bg-surface-2"><Icon icon={I.more} size={20} /></button>}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className="z-[90] min-w-[220px] rounded-2xl bg-elevated p-1.5 shadow-[var(--shadow-pop)] border border-line">
          {items.map((it, i) => it === 'sep' ? <DropdownMenu.Separator key={i} className="my-1 h-px bg-line" /> : (
            <DropdownMenu.Item key={i} disabled={it.disabled} onSelect={it.onSelect} className={cn('flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 text-[14.5px] font-medium outline-none data-[highlighted]:bg-surface-2 data-[disabled]:opacity-40', it.danger && 'text-down')}>
              {it.icon && <Icon icon={it.icon} size={18} />}{it.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-line-strong px-1 text-[11px] font-semibold text-ink-3">{children}</kbd>;
}

/** Etiket girişi: Enter/virgül ile ekle. */
export function TagInput({ value, onChange, placeholder, upper }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; upper?: boolean }) {
  const [text, setText] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const add = () => {
    const parts = text.split(',').map((s) => s.trim()).filter(Boolean).map((s) => (upper ? s.toLocaleUpperCase('tr-TR') : s));
    if (parts.length) onChange([...new Set([...value, ...parts])]);
    setText('');
  };
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-1.5 rounded-[var(--radius-field)] bg-[var(--field)] px-2 py-1.5 border border-transparent focus-within:border-accent focus-within:bg-surface cursor-text" onClick={() => ref.current?.focus()}>
      {value.map((t) => (
        <span key={t} className="inline-flex items-center gap-1 rounded-full bg-surface px-2.5 py-1 text-[13px] font-semibold dark:bg-surface-3">
          {t}
          <button type="button" aria-label={`${t} kaldır`} className="text-ink-3 hover:text-down" onClick={(e) => { e.stopPropagation(); onChange(value.filter((x) => x !== t)); }}><Icon icon={I.close} size={13} /></button>
        </span>
      ))}
      <input ref={ref} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); }
        else if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
      }} onBlur={add} placeholder={value.length ? '' : placeholder} className="min-w-[120px] flex-1 bg-transparent px-1.5 py-1 text-[14.5px] outline-none placeholder:text-ink-3" />
    </div>
  );
}
