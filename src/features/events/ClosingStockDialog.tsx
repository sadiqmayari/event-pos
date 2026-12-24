import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { errorMessage } from '../../lib/errors'
import { formatRs } from '../../lib/money'
import type { EventRow, Product } from '../../lib/types'
import { Button, cx, ErrorBox, Input, Modal, Select, Spinner } from '../../components/ui'
import { useToast } from '../../components/Toast'
import { PRODUCTS_KEY, useProducts } from '../products/useProducts'

const CATS = [
  { key: 'trial', label: 'Trials' },
  { key: 'damaged', label: 'Damaged' },
  { key: 'gift', label: 'Gifts / FOC' },
  { key: 'missing', label: 'Missing' },
] as const
type Cat = (typeof CATS)[number]['key']
type Entry = Partial<Record<Cat, string>>

const num = (v: string | undefined) => (v === undefined || v.trim() === '' ? 0 : Number(v))
const isWhole = (v: string | undefined) => { const n = num(v); return Number.isInteger(n) && n >= 0 }

/** End-of-event stock count: trials, damaged, gifts and missing are typed; the rest is returned. Stock ends at 0. */
export function ClosingStockDialog({ event, onClose, onDone }: { event: EventRow; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const qc = useQueryClient()
  const { data: products = [], isLoading } = useProducts(event.id)
  const [entries, setEntries] = useState<Record<string, Entry>>({})
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const withStock = useMemo(() => products.filter((p) => p.stock_qty > 0).sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)), [products])
  const oversold = useMemo(() => products.filter((p) => p.stock_qty < 0).sort((a, b) => a.name.localeCompare(b.name)), [products])
  const categories = useMemo(() => [...new Set(withStock.map((p) => p.category))].sort(), [withStock])
  const q = search.trim().toLowerCase()
  const visible = withStock.filter((p) => (!category || p.category === category) && (!q || p.name.toLowerCase().includes(q) || (p.sku ?? '').toLowerCase().includes(q)))

  const rowOf = (p: Product) => {
    const e = entries[p.id] ?? {}
    const used = CATS.reduce((t, c) => t + (isWhole(e[c.key]) ? num(e[c.key]) : 0), 0)
    const bad = CATS.some((c) => !isWhole(e[c.key])) || used > p.stock_qty
    return { e, used, bad, returned: Math.max(0, p.stock_qty - used) }
  }
  const totals = withStock.reduce((t, p) => {
    const r = rowOf(p)
    for (const c of CATS) t[c.key] += isWhole(r.e[c.key]) ? num(r.e[c.key]) : 0
    t.returned += r.returned; t.left += p.stock_qty; t.value += p.stock_qty * p.price
    if (r.bad) t.bad++
    return t
  }, { trial: 0, damaged: 0, gift: 0, missing: 0, returned: 0, left: 0, value: 0, bad: 0 })

  function set(id: string, cat: Cat, v: string) {
    setConfirming(false)
    setEntries((s) => ({ ...s, [id]: { ...s[id], [cat]: v.replace(/[^\d]/g, '') } }))
  }

  async function save() {
    setBusy(true); setError(null)
    const rows = withStock.map((p) => {
      const e = entries[p.id] ?? {}
      return { product_id: p.id, trial: num(e.trial), damaged: num(e.damaged), gift: num(e.gift), missing: num(e.missing) }
    }).filter((r) => r.trial || r.damaged || r.gift || r.missing)
    const { error } = await supabase.rpc('settle_event_stock', { p_event: event.id, p_rows: rows })
    setBusy(false)
    if (error) { setConfirming(false); return setError(errorMessage(error)) }
    await qc.invalidateQueries({ queryKey: PRODUCTS_KEY })
    toast('Closing stock count saved. All stock is now 0.')
    onDone()
  }

  const field = (p: Product, c: (typeof CATS)[number], bad: boolean) => (
    <Input aria-label={`${c.label} for ${p.name}`} inputMode="numeric" placeholder="0" value={entries[p.id]?.[c.key] ?? ''}
      onChange={(e) => set(p.id, c.key, e.target.value)}
      className={cx('h-11 text-center font-semibold tabular-nums', bad && 'border-rose-400 bg-rose-50')} />
  )

  return (
    <Modal open onClose={onClose} title={`Closing stock count · ${event.name}`} size="xl"
      footer={<>
        <div className="mr-auto self-center text-sm text-muted">
          {totals.bad ? <span className="font-semibold text-rose-700">{totals.bad} product(s) have more entered than in stock</span>
            : <>Returned to store: <b className="text-ink">{totals.returned}</b> of {totals.left} units</>}
        </div>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        {confirming
          ? <Button variant="danger" busy={busy} onClick={() => void save()}>Yes, set all stock to 0</Button>
          : <Button disabled={(!withStock.length && !oversold.length) || totals.bad > 0} onClick={() => setConfirming(true)}>Save count</Button>}
      </>}>
      {isLoading ? <div className="grid place-items-center p-10 text-teal-700"><Spinner className="size-8" /></div> : (
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Count what is left of each product. Type <b>trials</b>, <b>damaged / expired</b>, <b>gifts / FOC</b> and <b>missing</b>.
            Everything else is <b>returned</b> to the store automatically. Leave a box empty for 0.
            Do this after selling has stopped and every till shows no “to sync” badge.
          </p>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
            {[...CATS.map((c) => ({ label: c.label, v: totals[c.key] })), { label: 'Returned', v: totals.returned }, { label: 'In stock now', v: totals.left }].map((x) => (
              <div key={x.label} className="rounded-xl border border-line bg-slate-50 px-3 py-2">
                <div className="text-xs font-medium text-muted">{x.label}</div>
                <div className="text-lg font-extrabold tabular-nums">{x.v}</div>
              </div>
            ))}
          </div>

          {confirming && (
            <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
              This records {totals.trial} trials, {totals.damaged} damaged, {totals.gift} gifts, {totals.missing} missing and {totals.returned} returned
              ({formatRs(totals.value)} of stock at sale price), and sets the stock of {withStock.length} products to 0.
              Check the numbers, then press <b>Yes, set all stock to 0</b>.
            </div>
          )}
          {error && <ErrorBox>{error}</ErrorBox>}

          {oversold.length > 0 && (
            <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <b>Sold without recorded stock:</b> {oversold.map((p) => `${p.name} (${-p.stock_qty})`).join(', ')}. Saving the count adds these units as received, so their stock also ends at 0.
            </div>
          )}
          {!withStock.length ? oversold.length > 0 ? null : (
            <p className="rounded-xl bg-emerald-50 px-4 py-3 text-emerald-800">All stock is already 0 — nothing to count.</p>
          ) : <>
            <div className="flex flex-wrap gap-2">
              <Input icon={<Search className="size-4" />} className="w-full sm:min-w-60 sm:flex-1" type="search" placeholder="Search product…" value={search} onChange={(e) => setSearch(e.target.value)} />
              <Select className="flex-1 sm:w-auto sm:flex-none" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">All categories</option>
                {categories.map((c) => <option key={c}>{c}</option>)}
              </Select>
            </div>

            {/* phones: one card per product */}
            <ul className="space-y-2 md:hidden">
              {visible.map((p) => {
                const r = rowOf(p)
                return (
                  <li key={p.id} className={cx('rounded-2xl border bg-white p-3', r.bad ? 'border-rose-300' : 'border-line')}>
                    <div className="flex items-baseline gap-2">
                      <span className="min-w-0 flex-1 font-semibold">{p.name}</span>
                      <span className="text-sm text-muted">Left <b className="text-ink">{p.stock_qty}</b></span>
                    </div>
                    <div className="mt-2 grid grid-cols-4 gap-2">
                      {CATS.map((c) => <label key={c.key} className="text-center text-xs text-muted">{c.label}{field(p, c, r.bad)}</label>)}
                    </div>
                    <div className="mt-2 text-right text-sm">Returned <b className="tabular-nums">{r.bad ? '–' : r.returned}</b></div>
                  </li>
                )
              })}
            </ul>

            {/* tablet / laptop: table */}
            <div className="hidden overflow-x-auto rounded-2xl border border-line md:block">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs font-semibold tracking-wide text-slate-500 uppercase">
                  <tr>
                    <th className="px-3 py-2 text-left">Product</th>
                    <th className="px-3 py-2 text-right">Left</th>
                    {CATS.map((c) => <th key={c.key} className="w-24 px-2 py-2">{c.label}</th>)}
                    <th className="px-3 py-2 text-right">Returned</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((p) => {
                    const r = rowOf(p)
                    return (
                      <tr key={p.id} className={cx('border-t border-slate-100', r.bad && 'bg-rose-50/60')}>
                        <td className="px-3 py-1.5"><div className="font-semibold">{p.name}</div><div className="text-xs text-muted">{p.category}</div></td>
                        <td className="px-3 py-1.5 text-right font-bold tabular-nums">{p.stock_qty}</td>
                        {CATS.map((c) => <td key={c.key} className="px-2 py-1.5">{field(p, c, r.bad)}</td>)}
                        <td className="px-3 py-1.5 text-right font-bold tabular-nums text-teal-700">{r.bad ? '–' : r.returned}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>}
        </div>
      )}
    </Modal>
  )
}
