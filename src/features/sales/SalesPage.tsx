import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronUp, Printer, ScanBarcode, Search, ShoppingCart, X } from 'lucide-react'
import { Button, cx, EmptyState, ErrorBox, Input, Skeleton } from '../../components/ui'
import { formatRs } from '../../lib/money'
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
import { ProductGrid, QuickPicks } from './ProductGrid'
import { CartPanel } from './CartPanel'
import { LineEditDialog } from './LineEditDialog'
import { BillDiscountDialog } from './BillDiscountDialog'
import { PaymentDialog, runPrint } from './PaymentDialog'
import { getLastSale } from './submitSale'
import { MyCashDue } from '../collect/MyCashDue'
import { canUseCamera, DockedScanner, type ScanFeedback } from '../../components/CameraScanner'
import { useTopSellers } from './useTopSellers'
import { useAllowOversell } from '../settings/useSettings'

const SCAN_MODE_KEY = 'event-pos-scan-mode'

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
  const oversell = useAllowOversell()
  const [search, setSearch] = useState('')
  // Camera scan mode stays on (per device) until switched off, so phones don't reopen the camera for every customer.
  const [scanMode, setScanModeState] = useState(() => canUseCamera && localStorage.getItem(SCAN_MODE_KEY) === '1')
  const setScanMode = (on: boolean) => { setScanModeState(on); try { localStorage.setItem(SCAN_MODE_KEY, on ? '1' : '0') } catch { /* ignore */ } }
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
  const topIds = useTopSellers(currentEvent?.id ?? null)
  const quickPicks = useMemo(() => topIds.map((id) => products.find((p) => p.id === id))
    .filter((p): p is Product => !!p && p.active).slice(0, 6), [topIds, products])
  // units of each product the cart already uses (loose items + bundle components)
  const usage = useMemo(() => cartProductUsage(lines), [lines])
  const bundlesById = useMemo(() => new Map(bundles.map((b) => [b.id, b])), [bundles])

  // units in stock for each cart line, after everything else in the cart
  const inStock = useMemo(() => {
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
  // the most each cart line may have: its stock, or no limit when selling without stock is allowed
  const maxQty = useMemo(() => {
    if (!oversell) return inStock
    return new Map(lines.map((l) => {
      const b = l.bundle ? bundlesById.get(l.product_id) : undefined
      const ok = l.bundle ? Boolean(b?.active) && bundleAvailable(b!, productsById, usage, true) > 0 : Boolean(productsById.get(l.product_id)?.active)
      return [l.product_id, ok ? Infinity : 0]
    }))
  }, [oversell, inStock, lines, usage, bundlesById, productsById])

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
        canSell: bundleAvailable(b, productsById, usage, oversell) > 0,
        inCart: lines.find((l) => l.product_id === b.id)?.qty ?? 0,
        contents: b.bundle_items.map((i) => `${i.qty}× ${productsById.get(i.product_id)?.name ?? '?'}`).join(', '),
      }))
  }, [bundles, search, category, productsById, usage, lines, BUNDLES, oversell])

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
    const r = addBundle(b, { components }, bundleAvailable(b, productsById, usage, oversell))
    if (r === 'out') toast(`${b.name}: not enough stock`, 'error')
    else if (r === 'max') toast(`No more ${b.name} — stock is used up`, 'error')
    return r
  }

  function addProduct(p: Product) {
    // stock already taken by bundles in the cart counts too
    const taken = (usage.get(p.id) ?? 0) - (lines.find((l) => l.product_id === p.id)?.qty ?? 0)
    const r = add(p, oversell ? Infinity : p.stock_qty - taken)
    if (r === 'out') toast(`${p.name} is out of stock`, 'error')
    else if (r === 'max') toast(`Only ${p.stock_qty} ${p.name} in stock`, 'error')
    return r
  }

  // Phone camera scans: exact SKU / barcode only (no fuzzy name match).
  function addByCode(code: string): ScanFeedback {
    // A QR code may hold a link: also try its ?sku= / ?code= value and the last part of the path.
    const tries = [code]
    try {
      const u = new URL(code)
      for (const k of ['sku', 'code', 'barcode', 'id']) { const v = u.searchParams.get(k); if (v) tries.push(v) }
      const last = u.pathname.split('/').filter(Boolean).pop()
      if (last) tries.push(decodeURIComponent(last))
    } catch { /* not a link */ }
    let b: (typeof bundles)[number] | undefined, p: (typeof products)[number] | undefined
    for (const t of tries) {
      const q = t.trim().toLowerCase()
      b = bundles.find((x) => x.active && x.sku?.toLowerCase() === q)
      p = b ? undefined : products.find((x) => x.active && x.sku?.toLowerCase() === q)
      if (b || p) break
    }
    const item = b ?? p
    if (!item) return { ok: false, text: `No product with code ${code.length > 40 ? code.slice(0, 40) + '…' : code}` }
    const r = b ? addBundle_(b) : addProduct(p!)
    if (r === 'out') return { ok: false, text: `${item.name} is out of stock` }
    if (r === 'max') return { ok: false, text: `No more ${item.name} in stock` }
    return { ok: true, text: `✓ ${item.name}`, sub: formatRs(item.price) }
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

  const counts = new Map<string, number>()
  for (const p of products) if (p.active) counts.set(p.category, (counts.get(p.category) ?? 0) + 1)
  const activeCount = products.filter((p) => p.active).length
  const bundleCount = bundles.filter((b) => b.active).length
  const categoryOf = (id: string) => productsById.get(id)?.category ?? null
  const cart = (
    <CartPanel totals={totals} maxQty={maxQty} inStock={inStock} categoryOf={categoryOf}
      onEditLine={setEditing} onBillDiscount={() => setBillOpen(true)} onCharge={() => setPayOpen(true)}
      onClose={cartOpenMobile ? () => setCartOpenMobile(false) : undefined} />
  )

  return (
    <div className="relative flex h-full min-h-0 flex-col lg:flex-row">
      {/* products */}
      <section className="flex min-h-0 flex-1 flex-col">
        <div className="space-y-3 border-b border-line bg-canvas/95 px-3 pt-3 pb-2.5 backdrop-blur sm:px-4">
          <MyCashDue />
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-slate-400" aria-hidden />
              <Input ref={searchRef} type="search" autoFocus value={search} onChange={(e) => setSearch(e.target.value)}
                onKeyDown={onSearchKey} placeholder="Search or scan a code" aria-label="Search products or scan a barcode"
                className="h-13 rounded-2xl pr-11 pl-12 text-[17px] shadow-card" />
              {search && (
                <button type="button" aria-label="Clear search" onClick={() => { setSearch(''); searchRef.current?.focus() }}
                  className="absolute top-1/2 right-2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-slate-400 hover:bg-slate-100"><X className="size-4.5" /></button>
              )}
            </div>
            <Button variant="secondary" className="h-13 shrink-0 rounded-2xl px-3.5 shadow-card sm:px-4" busy={reprinting} onClick={reprintLast}
              title="Reprint the last receipt from this device" aria-label="Reprint last receipt" icon={<Printer className="size-5" />}>
              <span className="hidden sm:inline">Reprint last</span>
            </Button>
            {canUseCamera && (
              <Button variant={scanMode ? 'primary' : 'secondary'} className="h-13 shrink-0 rounded-2xl px-3.5 shadow-card" onClick={() => setScanMode(!scanMode)}
                title={scanMode ? 'Turn the camera off' : 'Scan barcodes with the camera'} aria-pressed={scanMode}
                aria-label="Scan with camera" icon={<ScanBarcode className="size-5" />} />
            )}
          </div>
          {scanMode && (
            <DockedScanner active={!payOpen && !cartOpenMobile && !billOpen && !editing} onCode={addByCode} onClose={() => setScanMode(false)}
              cartLine={`${totals.itemsCount} item${totals.itemsCount === 1 ? '' : 's'} · ${formatRs(totals.total)}`} />
          )}
          <div className="no-scrollbar -mx-3 flex gap-2 overflow-x-auto px-3 sm:-mx-4 sm:px-4">
            {['', ...(bundleCount ? [BUNDLES] : []), ...categories].map((c) => {
              const n = c === '' ? activeCount : c === BUNDLES ? bundleCount : counts.get(c) ?? 0
              return (
                <button key={c || 'all'} type="button" onClick={() => setCategory(c)} aria-pressed={category === c}
                  className={cx('h-10 shrink-0 rounded-full px-4 text-sm font-semibold whitespace-nowrap transition-colors',
                    category === c ? 'bg-ink text-white'
                      : c === BUNDLES ? 'bg-amber-50 text-amber-900 ring-1 ring-amber-300'
                      : 'bg-white text-slate-700 ring-1 ring-line hover:ring-slate-300')}>
                  {c === BUNDLES ? 'Bundles' : c || 'All'} <span className={cx('ml-0.5 tabular-nums', category === c ? 'text-white/70' : 'text-slate-400')}>{n}</span>
                </button>
              )
            })}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-24 lg:pb-4">
          {isLoading ? (
            <div className="grid grid-cols-2 gap-2.5 p-3 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-3 sm:p-4">
              {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-34 rounded-2xl" />)}
            </div>
          ) : products.length === 0 ? <div className="p-6"><EmptyState title="No products yet">Add products on the Stock page.</EmptyState></div>
            : <>
              {!search && !category && <QuickPicks products={quickPicks} inCart={usage} oversell={oversell} onAdd={addProduct} />}
              <BundleTiles tiles={bundleTiles} onAdd={addBundle_} />
              <ProductGrid products={visible} inCart={usage} oversell={oversell} onAdd={addProduct} />
            </>}
        </div>
      </section>

      {/* cart: side panel on tablet landscape / laptop */}
      <aside className="hidden min-h-0 p-3 pl-0 lg:flex lg:w-100 xl:w-110">
        <div className="flex w-full overflow-hidden rounded-3xl border border-line bg-white shadow-card">{cart}</div>
      </aside>

      {/* phones: floating summary bar, opens the cart as a bottom sheet */}
      {!cartOpenMobile && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 px-3 lg:hidden">
          <button type="button" onClick={() => setCartOpenMobile(true)}
            className="pointer-events-auto flex h-16 w-full items-center justify-between rounded-2xl bg-teal-700 pr-2 pl-4 text-white shadow-xl shadow-teal-900/25 active:scale-[0.99]">
            <span className="flex items-center gap-3">
              <span className="relative"><ShoppingCart className="size-6" aria-hidden />
                {totals.itemsCount > 0 && <span className="absolute -top-2 -right-2.5 grid h-5 min-w-5 place-items-center rounded-full bg-white px-1 text-[11px] font-extrabold text-teal-800">{totals.itemsCount}</span>}
              </span>
              <span className="text-left leading-tight">
                <span className="block text-xs font-semibold text-white/80">{totals.itemsCount ? 'Tap to review' : 'Cart is empty'}</span>
                <span className="block text-lg font-extrabold tabular-nums">{formatRs(totals.total)}</span>
              </span>
            </span>
            <span className="flex h-12 items-center gap-1 rounded-xl bg-white px-4 text-base font-extrabold text-teal-800">Charge<ChevronUp className="size-4.5" aria-hidden /></span>
          </button>
        </div>
      )}
      {cartOpenMobile && (
        <div className="fixed inset-0 z-40 flex animate-fade-in flex-col bg-slate-900/50 lg:hidden" onMouseDown={(e) => { if (e.target === e.currentTarget) setCartOpenMobile(false) }}>
          <div className="mt-auto flex h-[88dvh] animate-sheet-up flex-col overflow-hidden rounded-t-3xl bg-white shadow-pop">
            <div className="flex justify-center pt-2.5" aria-hidden><span className="h-1.5 w-10 rounded-full bg-slate-300" /></div>
            <div className="min-h-0 flex-1">{cart}</div>
          </div>
        </div>
      )}

      <LineEditDialog productId={editing} maxQty={editing ? maxQty.get(editing) ?? 0 : 0} inStock={editing ? inStock.get(editing) ?? 0 : 0} onClose={() => setEditing(null)} />
      <BillDiscountDialog open={billOpen} subtotal={totals.subtotal} onClose={() => setBillOpen(false)} />
      <PaymentDialog
        open={payOpen}
        totals={totals}
        onClose={() => { setPayOpen(false); setCartOpenMobile(false); if (!scanMode) setTimeout(() => searchRef.current?.focus(), 50) }}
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
