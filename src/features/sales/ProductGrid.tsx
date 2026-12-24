import { cx } from '../../components/ui'
import { formatRs } from '../../lib/money'
import { stockLevel, type Product } from '../../lib/types'

/** Soft background + strong text colour per category, so tiles are easy to tell apart without photos. */
const PALETTE = [
  ['bg-indigo-50', 'text-indigo-700'], ['bg-orange-50', 'text-orange-700'], ['bg-pink-50', 'text-pink-700'],
  ['bg-sky-50', 'text-sky-700'], ['bg-emerald-50', 'text-emerald-700'], ['bg-violet-50', 'text-violet-700'],
  ['bg-amber-50', 'text-amber-800'], ['bg-cyan-50', 'text-cyan-700'], ['bg-rose-50', 'text-rose-700'], ['bg-lime-50', 'text-lime-800'],
] as const

export function categoryColor(category: string | null | undefined): readonly [string, string] {
  const key = (category ?? '').trim().toLowerCase()
  let h = 0
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0
  return key ? PALETTE[h % PALETTE.length] : ['bg-slate-100', 'text-slate-700']
}

export function initialsOf(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean)
  if (!words.length) return '?'
  return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0]).toUpperCase()
}

/** Little coloured square with the product's initials. */
export function ProductMark({ name, category, className }: { name: string; category?: string | null; className?: string }) {
  const [bg, fg] = categoryColor(category)
  return <span className={cx('grid size-10 shrink-0 place-items-center rounded-xl text-[13px] font-extrabold', bg, fg, className)} aria-hidden>{initialsOf(name)}</span>
}

export function StockPill({ left, level, oversell }: { left: number; level: 'out' | 'low' | 'ok'; oversell: boolean }) {
  return (
    <span className={cx('rounded-full px-2 py-0.5 text-[11px] font-bold whitespace-nowrap',
      level === 'out' ? 'bg-rose-50 text-rose-700' : level === 'low' ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-600')}>
      {level === 'out' ? (left < 0 ? `−${-left} stock` : oversell ? 'No stock' : 'Sold out') : `${left} left`}
    </span>
  )
}

export function ProductGrid({ products, inCart, oversell, onAdd }: {
  products: Product[]
  inCart: Map<string, number>
  /** tiles stay tappable with no stock left */
  oversell: boolean
  onAdd: (p: Product) => void
}) {
  if (!products.length) {
    return <div className="p-10 text-center text-slate-500">No products match.</div>
  }
  return (
    <div className="grid grid-cols-2 gap-2.5 p-3 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-3 sm:p-4">
      {products.map((p) => {
        const qty = inCart.get(p.id) ?? 0
        const level = stockLevel(p)
        const left = p.stock_qty - qty
        const disabled = !oversell && left <= 0
        return (
          <button key={p.id} type="button" onClick={() => onAdd(p)} disabled={disabled}
            className={cx(
              'relative flex min-h-34 flex-col gap-2 rounded-2xl border-2 bg-white p-3 text-left shadow-card transition-[transform,border-color] duration-100 active:scale-[0.96]',
              qty > 0 ? 'border-teal-600' : 'border-transparent hover:border-slate-200',
              disabled && 'cursor-not-allowed opacity-50 active:scale-100',
            )}>
            <span className="flex items-start justify-between gap-2">
              <ProductMark name={p.name} category={p.category} />
              {qty > 0 && <span className="grid h-7 min-w-7 place-items-center rounded-full bg-teal-700 px-2 text-sm font-bold text-white tabular-nums">{qty}</span>}
            </span>
            <span className="line-clamp-2 text-[15px] leading-snug font-semibold text-ink">{p.name}</span>
            <span className="mt-auto flex items-center justify-between gap-1">
              <span className="text-[17px] font-extrabold tracking-tight tabular-nums">{formatRs(p.price)}</span>
              <StockPill left={p.stock_qty} level={level} oversell={oversell} />
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** One-tap row of the event's best sellers, pinned above the grid. */
export function QuickPicks({ products, inCart, oversell, onAdd }: {
  products: Product[]
  inCart: Map<string, number>
  /** tiles stay tappable with no stock left */
  oversell: boolean
  onAdd: (p: Product) => void
}) {
  if (!products.length) return null
  return (
    <div className="px-3 pt-3 sm:px-4">
      <p className="mb-1.5 text-xs font-bold tracking-wide text-muted uppercase">Best sellers</p>
      <div className="no-scrollbar -mx-3 flex gap-2 overflow-x-auto px-3 pb-1 sm:-mx-4 sm:px-4">
        {products.map((p) => {
          const qty = inCart.get(p.id) ?? 0
          const disabled = !oversell && p.stock_qty - qty <= 0
          return (
            <button key={p.id} type="button" onClick={() => onAdd(p)} disabled={disabled}
              className={cx('flex h-16 w-44 shrink-0 items-center gap-2.5 rounded-2xl border-2 bg-white px-2.5 text-left shadow-card transition-transform duration-100 active:scale-[0.96]',
                qty > 0 ? 'border-teal-600' : 'border-transparent', disabled && 'cursor-not-allowed opacity-50 active:scale-100')}>
              <ProductMark name={p.name} category={p.category} className="size-11" />
              <span className="min-w-0 flex-1 leading-tight">
                <span className="block truncate text-sm font-semibold text-ink">{p.name}</span>
                <span className="block text-[15px] font-extrabold tabular-nums">{formatRs(p.price)}</span>
              </span>
              {qty > 0 && <span className="grid h-6 min-w-6 place-items-center rounded-full bg-teal-700 px-1.5 text-xs font-bold text-white tabular-nums">{qty}</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}
