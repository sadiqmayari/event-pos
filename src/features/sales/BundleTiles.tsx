import { cx } from '../../components/ui'
import { formatRs } from '../../lib/money'
import type { Bundle } from '../../lib/types'

export interface BundleTile { bundle: Bundle; list: number; available: number; inCart: number; contents: string }

/** One tap adds the whole bundle at its bundle price. */
export function BundleTiles({ tiles, onAdd }: { tiles: BundleTile[]; onAdd: (b: Bundle) => void }) {
  if (!tiles.length) return null
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2 p-3 pb-0">
      {tiles.map(({ bundle: b, list, available, inCart, contents }) => {
        const disabled = available <= 0
        return (
          <button key={b.id} type="button" onClick={() => onAdd(b)} disabled={disabled}
            className={cx('relative flex min-h-28 flex-col justify-between rounded-2xl border-2 bg-amber-50 p-3 text-left shadow-sm transition active:scale-[0.97]',
              inCart > 0 ? 'border-teal-600' : 'border-amber-300', disabled && 'cursor-not-allowed opacity-45')}>
            {inCart > 0 && <span className="absolute -top-2 -right-2 grid size-8 place-items-center rounded-full bg-teal-600 text-sm font-bold text-white shadow">{inCart}</span>}
            <span>
              <span className="mr-1 rounded bg-amber-400 px-1.5 py-0.5 text-[11px] font-bold text-amber-950">BUNDLE</span>
              <span className="font-semibold leading-snug">{b.name}</span>
              <span className="mt-1 line-clamp-2 block text-xs text-slate-600">{contents}</span>
            </span>
            <span className="mt-2 flex items-end justify-between gap-1">
              <span>
                <span className="text-lg font-bold tabular-nums">{formatRs(b.price)}</span>
                {list > b.price && <span className="ml-1 text-xs text-emerald-700">save {formatRs(list - b.price)}</span>}
              </span>
              <span className={cx('text-xs font-semibold', disabled ? 'text-rose-600' : 'text-slate-500')}>{disabled ? 'Out' : `${available} left`}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
