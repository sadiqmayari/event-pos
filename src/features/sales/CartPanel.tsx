import { useState } from 'react'
import { ChevronDown, Minus, Plus, ShoppingCart, Trash2 } from 'lucide-react'
import { Badge, Button, cx, IconButton } from '../../components/ui'
import { formatRs } from '../../lib/money'
import { describeDiscount, type Totals } from '../../lib/pricing'
import { useCart } from './cartStore'
import { useCanDiscount } from '../discounts/useDiscountReasons'
import { ProductMark } from './ProductGrid'

export function CartPanel({ totals, maxQty, inStock, onEditLine, onBillDiscount, onCharge, onClose, categoryOf }: {
  totals: Totals
  /** most each line may have (its stock, or no limit for products allowed to sell without stock) */
  maxQty: Map<string, number>
  /** units in stock for each line, minus what the rest of the cart uses */
  inStock: Map<string, number>
  onEditLine: (productId: string) => void
  onBillDiscount: () => void
  onCharge: () => void
  /** phones: closes the cart sheet */
  onClose?: () => void
  categoryOf?: (productId: string) => string | null
}) {
  const { setQty, clear, billDiscount } = useCart()
  const canDiscount = useCanDiscount()
  const [confirmClear, setConfirmClear] = useState(false)
  const problems = totals.lines.filter((l) => (maxQty.get(l.product_id) ?? 0) < l.qty)

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-white">
      <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-3">
        <div className="leading-tight">
          <h2 className="text-xl font-extrabold tracking-tight">Cart</h2>
          <div className="text-sm text-muted">{totals.itemsCount} item{totals.itemsCount === 1 ? '' : 's'}</div>
        </div>
        <div className="flex items-center gap-1.5">
          {totals.lines.length > 0 && (confirmClear ? (
            <>
              <Button size="sm" variant="danger" onClick={() => { clear(); setConfirmClear(false) }}>Clear all</Button>
              <Button size="sm" variant="secondary" onClick={() => setConfirmClear(false)}>Keep</Button>
            </>
          ) : (
            <Button size="sm" variant="secondary" className="text-rose-700" onClick={() => setConfirmClear(true)}>Clear</Button>
          ))}
          {onClose && <IconButton label="Close cart" onClick={onClose} className="size-10 bg-slate-100"><ChevronDown className="size-5" /></IconButton>}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3">
        {totals.lines.length === 0 ? (
          <div className="grid h-full place-items-center p-6 text-center text-slate-400">
            <div>
              <div className="mx-auto grid size-14 place-items-center rounded-2xl bg-slate-100"><ShoppingCart className="size-7 text-slate-400" aria-hidden /></div>
              <p className="mt-3 font-medium text-slate-500">Tap a product to add it</p>
            </div>
          </div>
        ) : (
          <ul className="space-y-2 pb-3">
            {totals.lines.map((l) => {
              const stock = maxQty.get(l.product_id) ?? 0
              const short = stock < l.qty
              const real = inStock.get(l.product_id) ?? 0
              return (
                <li key={l.product_id} className={cx('flex items-center gap-3 rounded-2xl border p-2.5', short ? 'border-rose-300 bg-rose-50' : 'border-line')}>
                  <button type="button" onClick={() => onEditLine(l.product_id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                    {l.bundle
                      ? <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-amber-400 text-[10px] font-extrabold text-amber-950">BNDL</span>
                      : <ProductMark name={l.name} category={categoryOf?.(l.product_id)} />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-semibold">{l.name}</span>
                      {l.bundle && (
                        <span className="my-1 block space-y-0.5 border-l-2 border-amber-300 pl-2 text-[13px] text-slate-600">
                          {l.bundle.components.map((c) => (
                            <span key={c.product_id} className="block"><span className="font-semibold tabular-nums">{c.qty * l.qty}×</span> {c.name}</span>
                          ))}
                        </span>
                      )}
                      <span className="flex flex-wrap items-center gap-1.5 text-[13px] text-muted">
                        {formatRs(l.unit_price)} each
                        {l.discount?.value ? <Badge tone="teal">{describeDiscount(l.discount)}</Badge> : null}
                      </span>
                      {short && <span className="block text-xs font-semibold text-rose-700">{stock <= 0 ? 'Not available any more' : `Only ${stock} available`}</span>}
                      {!short && real < l.qty && <span className="block text-xs font-semibold text-amber-700">{real <= 0 ? 'Not in stock' : `Only ${real} in stock`}</span>}
                      <span className="mt-0.5 flex items-baseline gap-2">
                        <span className="text-base font-extrabold tabular-nums">{formatRs(l.lineTotal)}</span>
                        {l.discountAmount > 0 && <span className="text-xs text-slate-400 line-through tabular-nums">{formatRs(l.gross)}</span>}
                      </span>
                    </span>
                  </button>
                  <div className="flex items-center gap-0.5 rounded-xl bg-slate-100 p-1">
                    <button type="button" aria-label={l.qty === 1 ? `Remove ${l.name}` : 'Decrease'} onClick={() => setQty(l.product_id, l.qty - 1)}
                      className="grid size-10 place-items-center rounded-lg bg-white shadow-xs active:bg-slate-200">
                      {l.qty === 1 ? <Trash2 className="size-4.5 text-rose-600" /> : <Minus className="size-4.5" />}
                    </button>
                    <span className="w-8 text-center text-base font-extrabold tabular-nums">{l.qty}</span>
                    <button type="button" aria-label="Increase" disabled={l.qty >= stock} onClick={() => setQty(l.product_id, l.qty + 1)}
                      className="grid size-10 place-items-center rounded-lg bg-white shadow-xs active:bg-slate-200 disabled:opacity-35">
                      <Plus className="size-4.5" />
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="pb-safe space-y-1.5 border-t border-line bg-slate-50/70 px-4 pt-3 pb-4">
        <SumRow label="Subtotal" value={formatRs(totals.gross)} />
        {totals.lineDiscountTotal > 0 && <SumRow label="Item discounts" value={`− ${formatRs(totals.lineDiscountTotal)}`} />}
        <div className="flex items-center justify-between">
          <button type="button" onClick={onBillDiscount} disabled={!totals.lines.length || !canDiscount} hidden={!canDiscount && !billDiscount}
            className="-ml-2 h-10 rounded-lg px-2 font-bold text-teal-700 hover:bg-teal-50 disabled:text-slate-400">
            {billDiscount ? `Bill discount (${describeDiscount(billDiscount)})` : '+ Add discount'}
          </button>
          {totals.billDiscountAmount > 0 && <span className="text-slate-600 tabular-nums">− {formatRs(totals.billDiscountAmount)}</span>}
        </div>
        <div className="flex items-baseline justify-between">
          <span className="text-base font-bold">Total</span>
          <span className="text-3xl font-extrabold tracking-tight tabular-nums">{formatRs(totals.total)}</span>
        </div>
        {problems.length > 0 && <p className="text-sm font-semibold text-rose-700">Fix the items marked in red before charging.</p>}
        <Button size="lg" className="mt-1.5 h-15 w-full text-lg font-extrabold shadow-lg shadow-teal-700/25" disabled={!totals.lines.length || problems.length > 0} onClick={onCharge}>
          Charge {formatRs(totals.total)}
        </Button>
      </div>
    </div>
  )
}

function SumRow({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between text-[15px] text-slate-600"><span>{label}</span><span className="tabular-nums">{value}</span></div>
}
