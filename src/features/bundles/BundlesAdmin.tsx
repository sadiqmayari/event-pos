import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import type { Bundle, Product } from '../../lib/types'
import { formatRs, parseRs } from '../../lib/money'
import { errorMessage } from '../../lib/errors'
import { Badge, Button, EmptyState, ErrorBox, Field, Input, Modal, Select, Spinner } from '../../components/ui'
import { useToast } from '../../components/Toast'
import { useProducts } from '../products/useProducts'
import { BUNDLES_KEY, bundleAvailable, bundleListPrice, useBundles } from './useBundles'

/** Admin list of the open event's bundles (Products & stock page, Bundles tab). */
export function BundlesAdmin() {
  const { bundles, isLoading, error } = useBundles()
  const { products } = useProducts()
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const [editing, setEditing] = useState<Bundle | null>(null)
  const [open, setOpen] = useState(false)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="mr-auto text-slate-600">
          A bundle sells several products together at one price with a single tap. Stock is taken from each product.
        </p>
        <Button onClick={() => { setEditing(null); setOpen(true) }} disabled={!products.length}>+ New bundle</Button>
      </div>
      {error && <ErrorBox>Could not load bundles: {errorMessage(error)}</ErrorBox>}
      {isLoading ? <div className="grid place-items-center p-10 text-teal-700"><Spinner className="size-10" /></div>
        : bundles.length === 0 ? (
          <EmptyState title="No bundles yet">Create one, e.g. A + B + C (Rs 6,000) sold together for Rs 5,000.</EmptyState>
        ) : (
          <>
          <ul className="space-y-2 md:hidden">
            {bundles.map((b) => {
              const list = bundleListPrice(b, byId)
              return (
                <li key={b.id}>
                  <button type="button" onClick={() => { setEditing(b); setOpen(true) }}
                    className="w-full rounded-2xl border border-line bg-white p-3.5 text-left shadow-card active:bg-slate-50">
                    <span className="flex items-start gap-2">
                      <span className="min-w-0 flex-1 font-semibold">{b.name} {!b.active && <Badge>Off</Badge>}</span>
                      <span className="text-right font-extrabold tabular-nums">{formatRs(b.price)}</span>
                    </span>
                    <span className="mt-0.5 block text-xs text-muted">{b.bundle_items.map((i) => `${i.qty} x ${byId.get(i.product_id)?.name ?? '?'}`).join(', ')}</span>
                    <span className="mt-1.5 flex gap-3 text-xs tabular-nums">
                      <span className="text-muted">List {formatRs(list)}</span>
                      {list > b.price && <span className="text-emerald-700">Save {formatRs(list - b.price)}</span>}
                      <span className="ml-auto font-semibold">{bundleAvailable(b, byId, new Map())} can sell</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="hidden overflow-x-auto rounded-2xl border border-line bg-white shadow-card md:block">
            <table className="w-full min-w-[720px]">
              <thead className="bg-slate-50 text-left text-xs font-semibold tracking-wide text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-3">Bundle</th>
                  <th className="px-4 py-3">Items</th>
                  <th className="px-4 py-3 text-right">List total</th>
                  <th className="px-4 py-3 text-right">Bundle price</th>
                  <th className="px-4 py-3 text-right">Saving</th>
                  <th className="px-4 py-3 text-right">Can sell</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {bundles.map((b) => {
                  const list = bundleListPrice(b, byId)
                  return (
                    <tr key={b.id} className="cursor-pointer hover:bg-slate-50" onClick={() => { setEditing(b); setOpen(true) }}>
                      <td className="px-4 py-2">
                        <div className="font-semibold">{b.name} {!b.active && <Badge>Off</Badge>}</div>
                        {b.sku && <div className="text-xs text-slate-500">{b.sku}</div>}
                      </td>
                      <td className="px-4 py-2 text-sm text-slate-600">
                        {b.bundle_items.map((i) => `${i.qty} x ${byId.get(i.product_id)?.name ?? '?'}`).join(', ')}
                      </td>
                      <td className="px-4 py-2 text-right tabular-nums text-slate-500">{formatRs(list)}</td>
                      <td className="px-4 py-2 text-right font-semibold tabular-nums">{formatRs(b.price)}</td>
                      <td className="px-4 py-2 text-right tabular-nums text-emerald-700">{list > b.price ? formatRs(list - b.price) : '-'}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{bundleAvailable(b, byId, new Map())}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
      <BundleFormDialog open={open} bundle={editing} products={products} onClose={() => setOpen(false)} />
    </div>
  )
}

interface Row { product_id: string; qty: string }

function BundleFormDialog({ open, bundle, products, onClose }: { open: boolean; bundle: Bundle | null; products: Product[]; onClose: () => void }) {
  const toast = useToast()
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [sku, setSku] = useState('')
  const [price, setPrice] = useState('')
  const [active, setActive] = useState(true)
  const [rows, setRows] = useState<Row[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    if (!open) return
    setName(bundle?.name ?? '')
    setSku(bundle?.sku ?? '')
    setPrice(bundle ? String(bundle.price) : '')
    setActive(bundle?.active ?? true)
    setRows(bundle?.bundle_items.map((i) => ({ product_id: i.product_id, qty: String(i.qty) })) ?? [{ product_id: '', qty: '1' }])
    setError(null)
    setConfirmDelete(false)
  }, [open, bundle])

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const sorted = useMemo(() => [...products].sort((a, b) => a.name.localeCompare(b.name)), [products])
  const listTotal = rows.reduce((t, r) => t + (byId.get(r.product_id)?.price ?? 0) * (Number(r.qty) || 0), 0)
  const priceN = parseRs(price)

  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    const items = rows.filter((r) => r.product_id).map((r) => ({ product_id: r.product_id, qty: Number(r.qty) }))
    if (!name.trim()) return setError('Name is required.')
    if (!items.length) return setError('Add at least one product.')
    if (items.some((i) => !Number.isInteger(i.qty) || i.qty < 1)) return setError('Each quantity must be a whole number, 1 or more.')
    if (new Set(items.map((i) => i.product_id)).size !== items.length) return setError('Each product can appear only once; raise its quantity instead.')
    if (priceN === null || priceN < 0) return setError('Enter a valid bundle price (whole rupees).')
    if (priceN > listTotal) return setError(`Bundle price cannot be more than the items bought separately (${formatRs(listTotal)}).`)

    const fields = { name: name.trim(), sku: sku.trim() || null, price: priceN, active }
    setBusy(true)
    setError(null)
    try {
      let id = bundle?.id
      if (id) {
        const { error } = await supabase.from('bundles').update(fields).eq('id', id)
        if (error) throw error
        const { error: delErr } = await supabase.from('bundle_items').delete().eq('bundle_id', id)
        if (delErr) throw delErr
      } else {
        const { data, error } = await supabase.from('bundles').insert(fields).select('id').single()
        if (error) throw error
        id = (data as { id: string }).id
      }
      const { error: itemsErr } = await supabase.from('bundle_items').insert(items.map((i) => ({ ...i, bundle_id: id })))
      if (itemsErr) throw itemsErr
      // touch the bundle so other devices refresh (only `bundles` is in realtime)
      await supabase.from('bundles').update({ name: fields.name }).eq('id', id!)
      await qc.invalidateQueries({ queryKey: BUNDLES_KEY })
      toast(bundle ? 'Bundle saved' : 'Bundle added')
      onClose()
    } catch (err) {
      const msg = errorMessage(err)
      setError(/duplicate|unique/i.test(msg) ? 'Another bundle already uses this SKU.' : msg)
    } finally {
      setBusy(false)
    }
  }

  async function onDelete() {
    if (!bundle) return
    setBusy(true)
    const { error } = await supabase.from('bundles').delete().eq('id', bundle.id)
    setBusy(false)
    if (error) {
      setConfirmDelete(false)
      setError(error.code === '23503' ? 'This bundle has already been sold, so it cannot be deleted. Untick "Active" to hide it instead.' : errorMessage(error))
      return
    }
    await qc.invalidateQueries({ queryKey: BUNDLES_KEY })
    toast('Bundle deleted')
    onClose()
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={bundle ? 'Edit bundle' : 'New bundle'}
      footer={
        <>
          {bundle && !confirmDelete && (
            <Button variant="ghost" className="mr-auto text-rose-600" onClick={() => setConfirmDelete(true)}>Delete…</Button>
          )}
          {confirmDelete && (
            <div className="mr-auto flex items-center gap-2">
              <span className="text-sm text-rose-700">Delete permanently?</span>
              <Button variant="danger" size="sm" busy={busy} onClick={() => void onDelete()}>Yes, delete</Button>
              <Button variant="secondary" size="sm" onClick={() => setConfirmDelete(false)}>No</Button>
            </div>
          )}
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="bundle-form" busy={busy}>Save</Button>
        </>
      }
    >
      <form id="bundle-form" onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><ErrorBox>{error}</ErrorBox></div>}
        <div className="sm:col-span-2">
          <Field label="Bundle name *"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} required placeholder="Gift set" /></Field>
        </div>
        <Field label="SKU / barcode" hint="Optional. Scanning it adds the bundle.">
          <Input value={sku} onChange={(e) => setSku(e.target.value)} />
        </Field>
        <label className="flex items-center gap-3 self-end pb-3">
          <input type="checkbox" className="size-6 accent-teal-700" checked={active} onChange={(e) => setActive(e.target.checked)} />
          <span className="font-medium">Active (shown on sales screen)</span>
        </label>

        <div className="space-y-2 sm:col-span-2">
          <div className="text-sm font-semibold text-slate-700">Products in the bundle *</div>
          {rows.map((r, i) => (
            <div key={i} className="flex gap-2">
              <Select className="flex-1" value={r.product_id} onChange={(e) => setRow(i, { product_id: e.target.value })}>
                <option value="">Choose a product…</option>
                {sorted.map((p) => <option key={p.id} value={p.id}>{p.name} — {formatRs(p.price)}{p.active ? '' : ' (off)'}</option>)}
              </Select>
              <Input className="w-20" inputMode="numeric" aria-label="Quantity" value={r.qty} onChange={(e) => setRow(i, { qty: e.target.value })} />
              <Button variant="ghost" aria-label="Remove" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} disabled={rows.length === 1}>✕</Button>
            </div>
          ))}
          <Button variant="secondary" size="sm" onClick={() => setRows((rs) => [...rs, { product_id: '', qty: '1' }])}>+ Add product</Button>
        </div>

        <Field label="Bundle price (Rs) *">
          <Input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} required placeholder="5000" />
        </Field>
        <div className="self-end pb-2 text-sm">
          <div className="text-slate-600">Bought separately: <b className="tabular-nums">{formatRs(listTotal)}</b></div>
          {priceN !== null && listTotal > 0 && (
            priceN <= listTotal
              ? <div className="text-emerald-700">Customer saves <b className="tabular-nums">{formatRs(listTotal - priceN)}</b></div>
              : <div className="text-rose-700">Price is above the separate total</div>
          )}
        </div>
      </form>
    </Modal>
  )
}
