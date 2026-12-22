import { twMerge } from 'tailwind-merge'
import { X } from 'lucide-react'
import { useEffect, useRef, type ButtonHTMLAttributes, type ComponentProps, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'

/** Join class names; later Tailwind classes override earlier conflicting ones (e.g. w-auto beats w-full). */
export function cx(...c: (string | false | null | undefined)[]) {
  return twMerge(c.filter(Boolean).join(' '))
}

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'success' | 'outline'
const variants: Record<Variant, string> = {
  primary: 'bg-teal-700 text-white shadow-sm hover:bg-teal-800 active:bg-teal-900 disabled:bg-teal-700/45',
  success: 'bg-teal-700 text-white shadow-sm hover:bg-teal-800 active:bg-teal-900 disabled:bg-teal-700/45',
  secondary: 'bg-white text-slate-800 border border-slate-300 shadow-xs hover:bg-slate-50 active:bg-slate-100 disabled:text-slate-400 disabled:bg-slate-50',
  outline: 'bg-white text-teal-800 border border-teal-300 hover:bg-teal-50 active:bg-teal-100 disabled:text-slate-400',
  danger: 'bg-rose-600 text-white shadow-sm hover:bg-rose-700 active:bg-rose-800 disabled:bg-rose-600/45',
  ghost: 'bg-transparent text-slate-700 hover:bg-slate-100 active:bg-slate-200 disabled:text-slate-400',
}
const sizes = { sm: 'h-10 px-3 text-sm rounded-xl', md: 'h-12 px-4 text-base rounded-xl', lg: 'h-14 px-6 text-lg rounded-2xl' }

export function Button({
  variant = 'primary', size = 'md', className, busy, icon, children, disabled, ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: keyof typeof sizes; busy?: boolean; icon?: ReactNode }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      className={cx(
        'inline-flex items-center justify-center gap-2 font-semibold transition-[background-color,transform] duration-100 select-none active:scale-[0.98]',
        'disabled:cursor-not-allowed disabled:active:scale-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600',
        variants[variant], sizes[size], className,
      )}
    >
      {busy ? <Spinner className="size-5" /> : icon}
      {children}
    </button>
  )
}

/** Square icon-only button; always give it a label for screen readers. */
export function IconButton({ label, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label} {...rest}
      className={cx('grid size-11 shrink-0 place-items-center rounded-xl text-slate-600 transition-colors hover:bg-slate-100 active:bg-slate-200 disabled:opacity-40',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600', className)}>
      {children}
    </button>
  )
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={cx('animate-spin', className ?? 'size-6')} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity=".25" strokeWidth="4" />
      <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
    </svg>
  )
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-semibold text-slate-700">{label}</span>
      {children}
      {error ? <span className="mt-1 block text-sm font-medium text-rose-600">{error}</span>
        : hint ? <span className="mt-1 block text-xs text-slate-500">{hint}</span> : null}
    </label>
  )
}

const inputCls = 'block w-full h-12 rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 shadow-xs placeholder:text-slate-400 transition-shadow focus:border-teal-600 focus:outline-none focus:ring-4 focus:ring-teal-600/15 disabled:bg-slate-100 disabled:text-slate-500'

/** Text input; `icon` puts an icon inside on the left. */
export function Input({ className, icon, ...rest }: ComponentProps<'input'> & { icon?: ReactNode }) {
  if (!icon) return <input {...rest} className={cx(inputCls, className)} />
  return (
    <div className="relative flex-1">
      <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-slate-400">{icon}</span>
      <input {...rest} className={cx(inputCls, 'pl-11', className)} />
    </div>
  )
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...rest} className={cx(inputCls, 'pr-8', className)}>{children}</select>
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={cx(inputCls, 'h-auto min-h-24 py-2.5', className)} />
}

type Tone = 'slate' | 'green' | 'amber' | 'red' | 'teal' | 'blue'
const tones: Record<Tone, string> = {
  slate: 'bg-slate-100 text-slate-700 ring-slate-200',
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  red: 'bg-rose-50 text-rose-700 ring-rose-200',
  teal: 'bg-teal-50 text-teal-800 ring-teal-200',
  blue: 'bg-sky-50 text-sky-800 ring-sky-200',
}
export function Badge({ tone = 'slate', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset whitespace-nowrap', tones[tone], className)}>
      {children}
    </span>
  )
}

/** Dialog: a bottom sheet on phones, a centred card on larger screens. */
export function Modal({
  open, onClose, title, children, footer, size = 'md',
}: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    // Only the top-most dialog closes on Escape (e.g. the camera scanner over the product form).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const all = document.querySelectorAll('[role="dialog"]')
      if (all[all.length - 1] === ref.current) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])
  if (!open) return null
  const w = { sm: 'sm:max-w-md', md: 'sm:max-w-xl', lg: 'sm:max-w-3xl', xl: 'sm:max-w-5xl' }[size]
  return (
    <div className="fixed inset-0 z-50 flex animate-fade-in items-end justify-center bg-slate-900/50 backdrop-blur-[2px] sm:items-center sm:p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title}
        className={cx('flex max-h-[98dvh] w-full animate-sheet-up sm:max-h-[94dvh] flex-col rounded-t-3xl bg-white shadow-pop sm:rounded-3xl', w)}>
        <div className="flex justify-center pt-2.5 sm:hidden" aria-hidden><span className="h-1.5 w-10 rounded-full bg-slate-300" /></div>
        <div className="flex items-center justify-between gap-3 px-5 pt-2 pb-3 sm:pt-4">
          <h2 className="text-lg font-bold tracking-tight text-ink">{title}</h2>
          <IconButton label="Close" onClick={onClose} className="-mr-2 size-10 rounded-full bg-slate-100 text-slate-600 hover:bg-slate-200"><X className="size-5" /></IconButton>
        </div>
        <div className="flex-1 overflow-y-auto px-5 pb-4">{children}</div>
        {footer && <div className="pb-safe flex flex-wrap justify-end gap-2 border-t border-line bg-slate-50/70 px-5 py-3 sm:rounded-b-3xl">{footer}</div>}
      </div>
    </div>
  )
}

export function Card({ className, children, ...rest }: ComponentProps<'div'>) {
  return <div {...rest} className={cx('rounded-2xl border border-line bg-white shadow-card', className)}>{children}</div>
}

/** Page title row with optional subtitle and actions on the right. */
export function PageHeader({ title, subtitle, actions }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-extrabold tracking-tight text-ink sm:text-[28px]">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

/** Pill tab switcher. */
export function Segmented<T extends string>({ value, onChange, options, className }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode }[]; className?: string
}) {
  return (
    <div role="tablist" className={cx('no-scrollbar inline-flex max-w-full gap-1 overflow-x-auto rounded-2xl bg-slate-100 p-1', className)}>
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={value === o.value} onClick={() => onChange(o.value)}
          className={cx('h-10 shrink-0 rounded-xl px-4 text-sm font-semibold whitespace-nowrap transition-colors',
            value === o.value ? 'bg-white text-ink shadow-card' : 'text-slate-600 hover:text-ink')}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** KPI tile. */
export function Stat({ label, value, hint, tone = 'slate', className }: { label: ReactNode; value: ReactNode; hint?: ReactNode; tone?: 'slate' | 'teal' | 'amber' | 'red'; className?: string }) {
  const t = { slate: 'text-ink', teal: 'text-teal-700', amber: 'text-amber-700', red: 'text-rose-700' }[tone]
  return (
    <Card className={cx('p-4', className)}>
      <div className="text-sm font-medium text-muted">{label}</div>
      <div className={cx('mt-1 text-2xl font-extrabold tracking-tight tabular-nums', t)}>{value}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </Card>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx('animate-pulse rounded-xl bg-slate-200/70', className)} aria-hidden />
}

export function EmptyState({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 bg-white/60 p-10 text-center">
      {icon && <div className="mx-auto mb-3 grid size-12 place-items-center rounded-2xl bg-slate-100 text-slate-500">{icon}</div>}
      <p className="text-lg font-semibold text-slate-800">{title}</p>
      {children && <div className="mt-2 text-slate-500">{children}</div>}
    </div>
  )
}

export function ErrorBox({ children }: { children: ReactNode }) {
  return <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 font-medium text-rose-800">{children}</div>
}
