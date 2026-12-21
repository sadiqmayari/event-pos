import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Button, cx, EmptyState, ErrorBox, Input, Spinner } from '../../components/ui'
import { useToast } from '../../components/Toast'
import { errorMessage } from '../../lib/errors'
import { computeTotals } from '../../lib/pricing'
import type { Bundle, Product } from '../../lib/types'
import { bundleAvailable, bundleListPrice, cartProductUsage, useBundles } from '../bundles/useBundles'
import { BundleTiles, type BundleTile } from './BundleTiles'
import { useProducts } from '../products/useProducts'
import { useCart } from './cartStore'
import { pendingQtyByProduct, useOutbox } from '../offline/outbox'
import { useCurrentEvent } from '../events/useEvents'
import { useAuth } from '../../auth/AuthProvider'
import { Link } from 'react-router'
import { ProductGrid } from './ProductGrid'
import { CartPanel } from './CartPanel'
import { LineEditDialog } from './LineEditDialog'
import { BillDiscountDialog } from './BillDiscountDialog'
import { PaymentDialog, runPrint } from './PaymentDialog'
import { getLastSale } from './submitSale'
import { MyCashDue } from '../collect/MyCashDue'

export function SalesPage() {
  const toast = useToast()
  const { event: currentEvent, isLoading: eventLoading } = useCurrentEvent()
  const { isAdmin } = useAuth()
  const { products: serverProducts, categories, isLoading, error } = useProducts()
  const outbox = useOutbox((s) => s.items)
  // stock still to be deducted by sales waiting in the offline queue
  const products = useMemo(() => {
    const pending = pendingQtyByProduct(outbox)
    return pending.size ? serverProducts.map((p) => ({ ...p, stock_qty: p.stock_qty - (pending.get(p.id) ?? 0) })) : serverProducts
  }, [serverProducts, outbox])
  const { lines, billDiscount, add, addBundle, setQty, remove, setPrice } = useCart()
  const { bundles } = useBundles()
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [billOpen, setBillOpen] = useState(false)
  const [payOpen, setPayOpen] = useState(false)
  const [cartOpenMobile, setCartOpenMobile] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const [reprinting, setReprinting] = useState(false)

  function reprintLast() {
    const last = getLastSale()
    if (!last) return toast('No sale on this device yet', 'error')
    void runPrint(last, true, (s) => {
      setReprinting(s.state === 'printing')
      if (s.state === 'done') toast(s.warning ?? `Reprinted invoice #${last.invoice_no}`, s.warning ? 'error' : 'success')
    })
  }

  const productsById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products])
  const totals = useMemo(() => computeTotals(lines, billDiscount), [lines, billDiscount])
  // units of each product the cart already uses (loose items + bundle components)
  const usage = useMemo(() => cartProductUsage(lines), [lines])
  const bundlesById = useMemo(() => new Map(bundles.map((b) => [b.id, b])), [bundles])

  // the most each cart line may have, given stock and everything else in the cart
  const maxQty = useMemo(() => {
    const m = new Map<string, number>()
    for (const l of lines) {
      if (l.bundle) {
        const b = bundlesById.get(l.product_id)
        const without = new Map(usage)
        for (const c of l.bundle.components) without.set(c.product_id, (without.get(c.product_id) ?? 0) - c.qty * l.qty)
        m.set(l.product_id, b && b.active ? bundleAvailable(b, productsById, without) : 0)
      } else {
        const p = productsById.get(l.product_id)
        m.set(l.product_id, p && p.active ? p.stock_qty - ((usage.get(p.id) ?? 0) - l.qty) : 0)
      }
    }
    return m
  }, [lines, usage, bundlesById, productsById])

  const BUNDLES = '\u0000bundles'
  const bundleTiles: BundleTile[] = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (category && category !== BUNDLES) return []
    return bundles
      .filter((b) => b.active && (!q || b.name.toLowerCase().includes(q) || (b.sku ?? '').toLowerCase().includes(q)))
      .map((b) => ({
        bundle: b,
        list: bundleListPrice(b, productsById),
        available: bundleAvailable(b, productsById, usage),
        inCart: lines.find((l) => l.product_id === b.id)?.qty ?? 0,
        contents: b.bundle_items.map((i) => `${i.qty}× ${productsById.get(i.product_id)?.name ?? '?'}`).join(', '),
      }))
  }, [bundles, search, category, productsById, usage, lines, BUNDLES])

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (category === BUNDLES) return []
    return products.filter((p) => p.active
      && (!category || p.category === category)
      && (!q || p.name.toLowerCase().includes(q) || (p.sku ?? '').toLowerCase().includes(q)))
  }, [products, search, category, BUNDLES])

  // Keep cart prices in step with live price changes from the admin.
  useEffect(() => {
    if (payOpen) return
    for (const l of lines) {
      const p = l.bundle ? bundlesById.get(l.product_id) : productsById.get(l.product_id)
      if (p && p.price !== l.unit_price) {
        setPrice(l.product_id, p.price)
        toast(`Price of ${p.name} changed to Rs ${p.price.toLocaleString('en-US')}`, 'info')
      }
    }
  }, [productsById, bundlesById, lines, payOpen, setPrice, toast])

  function addBundle_(b: Bundle) {
    const components = b.bundle_items.map((i) => {
      const p = productsById.get(i.product_id)
      return { product_id: i.product_id, name: p?.name ?? '?', qty: i.qty, unit_price: p?.price ?? 0 }
    })
    const r = addBundle(b, { components }, bundleAvailable(b, productsById, usage))
    if (r === 'out') toast(`${b.name}: not enough stock`, 'error')
    else if (r === 'max') toast(`No more ${b.name} — stock is used up`, 'error')
  }

  function addProduct(p: Product) {
    // stock already taken by bundles in the cart counts too
    const taken = (usage.get(p.id) ?? 0) - (lines.find((l) => l.product_id === p.id)?.qty ?? 0)
    const r = add(taken > 0 ? { ...p, stock_qty: p.stock_qty - taken } : p)
    if (r === 'out') toast(`${p.name} is out of stock`, 'error')
    else if (r === 'max') toast(`Only ${p.stock_qty} ${p.name} in stock`, 'error')
  }

  // Barcode scanners type the code then press Enter.
  function onSearchKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return
    const q = search.trim().toLowerCase()
    if (!q) return
    const exactBundle = bundles.find((b) => b.active && b.sku?.toLowerCase() === q)
    if (exactBundle) { addBundle_(exactBundle); setSearch(''); return }
    const exact = products.find((p) => p.active && p.sku?.toLowerCase() === q)
    const target = exact ?? (visible.length === 1 ? visible[0] : null)
    if (target) {
      addProduct(target)
      setSearch('')
    } else {
      toast(`No product with code “${search.trim()}”`, 'error')
    }
  }

  if (!currentEvent && !eventLoading) {
    return (
      <div className="mx-auto max-w-xl p-6">
        <EmptyState title="No event is open">
          Sales start once an admin opens an event.{' '}
          {isAdmin && <Link className="font-semibold text-teal-700 underline" to="/events">Open the Events page</Link>}
        </EmptyState>
      </div>
    )
  }

  if (error && !products.length) return <div className="p-6"><ErrorBox>Could not load products: {errorMessage(error)}</ErrorBox></div>

  return (
    <div className="flex h-full min-h-0 flex-col lg:flex-row">
      {/* products */}
      <section className="flex min-h-0 flex-1 flex-col">
        <div className="space-y-2 border-b border-slate-200 bg-slate-50 p-3">
          <MyCashDue />
          <div className="flex gap-2">
            <Input ref={searchRef} type="search" autoFocus value={search} onChange={(e) => setSearch(e.target.value)}
              onKeyDown={onSearchKey} placeholder="Search name, or scan / type SKU and press Enter" className="h-14 flex-1 text-lg" />
            <Button variant="secondary" className="h-14 shrink-0" busy={reprinting} onClick={reprintLast} title="Reprint the last receipt from this device">
              Reprint last
            </Button>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {['', ...(bundles.some((b) => b.active) ? [BUNDLES] : []), ...categories].map((c) => (
              <button key={c || 'all'} type="button" onClick={() => setCategory(c)}
                className={cx('h-11 shrink-0 rounded-full px-4 font-semibold whitespace-nowrap',
                  category === c ? 'bg-slate-900 text-white' : c === BUNDLES ? 'bg-amber-100 text-amber-900 ring-1 ring-amber-300' : 'bg-white text-slate-700 ring-1 ring-slate-200')}>
                {c === BUNDLES ? 'Bundles' : c || 'All'}
              </button>
            ))}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {isLoading ? <div className="grid place-items-center p-10 text-teal-700"><Spinner className="size-10" /></div>
            : products.length === 0 ? <div className="p-6"><EmptyState title="No products yet">Add products on the Stock page.</EmptyState></div>
            : <>
              <BundleTiles tiles={bundleTiles} onAdd={addBundle_} />
              <ProductGrid products={visible} inCart={usage} onAdd={addProduct} />
            </>}
        </div>
      </section>

      {/* cart: side panel on tablet landscape / laptop, bottom sheet on narrow screens */}
      <aside className={cx(
        'min-h-0 border-slate-200 lg:flex lg:w-100 lg:border-l xl:w-110',
        cartOpenMobile ? 'fixed inset-0 top-16 z-30 flex' : 'hidden',
      )}>
        <div className="flex w-full flex-col">
          <button type="button" className="h-11 bg-slate-100 font-semibold lg:hidden" onClick={() => setCartOpenMobile(false)}>▼ Back to products</button>
          <div className="min-h-0 flex-1">
            <CartPanel totals={totals} maxQty={maxQty}
              onEditLine={setEditing} onBillDiscount={() => setBillOpen(true)} onCharge={() => setPayOpen(true)} />
          </div>
        </div>
      </aside>
      {!cartOpenMobile && (
        <button type="button" onClick={() => setCartOpenMobile(true)}
          className="flex h-16 items-center justify-between bg-teal-700 px-5 text-lg font-bold text-white lg:hidden">
          <span>Cart · {totals.itemsCount}</span><span>Rs {totals.total.toLocaleString('en-US')} ▲</span>
        </button>
      )}

      <LineEditDialog productId={editing} maxQty={editing ? maxQty.get(editing) ?? 0 : 0} onClose={() => setEditing(null)} />
      <BillDiscountDialog open={billOpen} subtotal={totals.subtotal} onClose={() => setBillOpen(false)} />
      <PaymentDialog
        open={payOpen}
        totals={totals}
        onClose={() => { setPayOpen(false); setCartOpenMobile(false); setTimeout(() => searchRef.current?.focus(), 50) }}
        onFixStock={(shortages) => {
          let bundleHit = false
          for (const s of shortages) {
            if (lines.some((l) => l.product_id === s.product_id)) (s.available > 0 ? setQty(s.product_id, s.available) : remove(s.product_id))
            else bundleHit = true
          }
          toast(bundleHit ? 'Some bundle items are short — check the bundles in the cart' : 'Cart updated to match available stock', 'info')
        }}
        onFixPrices={(changes) => {
          for (const c of changes) setPrice(c.bundle_id ?? c.product_id, c.new_price)
          toast('Prices updated — please check the new total', 'info')
        }}
      />
    </div>
  )
}
