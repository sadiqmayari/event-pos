import { ChevronRight } from 'lucide-react'
import { formatRs } from '../../lib/money'
import { formatDate, formatTime } from '../../lib/time'
import { REFUND_LABEL, type SaleReturn } from '../../lib/types'

export const returnedItemsText = (r: SaleReturn) => r.items.map((i) => `${i.qty} x ${i.name}${i.damaged ? ' (damaged)' : ''}`).join(', ')

/** Returns, one per row, each showing the invoice it came from. */
export function ReturnsTable({ rows, onOpen }: { rows: SaleReturn[]; onOpen: (id: string) => void }) {
  return (
    <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-line bg-white shadow-card">
      {rows.map((r) => (
        <li key={r.id}>
          <button type="button" onClick={() => onOpen(r.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50 active:bg-slate-100">
            <span className="min-w-0 flex-1">
              <span className="font-extrabold">R-{r.return_no}</span> <span className="text-sm text-muted">from invoice <b className="text-ink">#{r.invoice_no}</b></span>
              <span className="block truncate text-sm text-slate-600">{returnedItemsText(r)}</span>
              <span className="block truncate text-xs text-muted">{formatDate(r.created_at)} {formatTime(r.created_at)} · {r.created_by_name} · {r.reason}</span>
            </span>
            <span className="text-right"><span className="block font-extrabold text-rose-700 tabular-nums">-{formatRs(r.total)}</span><span className="block text-xs text-muted">{REFUND_LABEL[r.refund_method]}</span></span>
            <ChevronRight className="size-5 shrink-0 text-slate-300" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  )
}
