import { Package } from 'lucide-react'
import { cx } from '../../components/ui'
import { formatRs } from '../../lib/money'
import type { Bundle } from '../../lib/types'

export interface BundleTile { bundle: Bundle; list: number; available: number; canSell: boolean; inCart: number; contents: string }

/** One tap adds the whole bundle at its bundle price. */
export function BundleTiles({ tiles, onAdd }: { tiles: BundleTile[]; onAdd: (b: Bundle) => void }) {
  if (!tiles.length) return null
  return (
    <div className="grid grid-cols-1 gap-2.5 p-3 pb-0 min-[420px]:grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(220px,1fr))] sm:gap-3 sm:p-4 sm:pb-0">
      {tiles.map(({ bundle: b, list, available, canSell, inCart, contents }) => {
        const disabled = !canSell
        return (
          <button key={b.id} type="button" onClick={() => onAdd(b)} disabled={disabled}
            className={cx('relative flex min-h-34 flex-col gap-2 rounded-2xl border-2 bg-amber-50/70 p-3 text-left shadow-card transition-[transform,border-color] duration-100 active:scale-[0.97]',
              inCart > 0 ? 'border-teal-600' : 'border-amber-200 hover:border-amber-300', disabled && 'cursor-not-allowed opacity-50 active:scale-100')}>
            <span className="flex items-start justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-2 py-1 text-[11px] font-extrabold tracking-wide text-amber-950 uppercase">
                <Package className="size-3.5" aria-hidden />Bundle
              </span>
              {inCart > 0 && <span className="grid h-7 min-w-7 place-items-center rounded-full bg-teal-700 px-2 text-sm font-bold text-white tabular-nums">{inCart}</span>}
            </span>
            <span>
              <span className="block text-[15px] leading-snug font-semibold text-ink">{b.name}</span>
              <span className="mt-0.5 line-clamp-2 block text-xs text-slate-600">{contents}</span>
            </span>
            <span className="mt-auto flex items-center justify-between gap-1">
              <span className="flex items-baseline gap-1.5">
                <span className="text-[17px] font-extrabold tracking-tight tabular-nums">{formatRs(b.price)}</span>
                {list > b.price && <span className="text-xs font-semibold text-emerald-700">save {formatRs(list - b.price)}</span>}
              </span>
              <span className={cx('rounded-full px-2 py-0.5 text-[11px] font-bold', available <= 0 ? 'bg-rose-50 text-rose-700' : 'bg-white/80 text-slate-600')}>
                {disabled ? 'Sold out' : available <= 0 ? 'No stock' : `${available} left`}
              </span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
