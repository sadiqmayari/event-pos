import { useMemo, useState } from 'react'
import { useAuth } from '../../auth/AuthProvider'
import { formatRs } from '../../lib/money'
import { stockLevel, type Product } from '../../lib/types'
import { downloadFile, toCsv } from '../../lib/csv'
import { localDateKey } from '../../lib/time'
import { errorMessage } from '../../lib/errors'
import { Badge, Button, cx, EmptyState, ErrorBox, Input, Select, Spinner } from '../../components/ui'
import { useProducts } from './useProducts'
import { StockBadge } from './StockBadge'
import { ProductFormDialog } from './ProductFormDialog'
import { StockAdjustDialog } from './StockAdjustDialog'
import { CsvImportDialog } from './CsvImportDialog'
import { CopyCatalogDialog } from './CopyCatalogDialog'
import { BundlesAdmin } from '../bundles/BundlesAdmin'

type StockFilter = 'all' | 'low' | 'out' | 'inactive'

export function ProductsPage() {
  const { isAdmin } = useAuth()
  const { products, categories, isLoading, error } = useProducts()
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [stockFilter, setStockFilter] = useState<StockFilter>('all')
  const [editing, setEditing] = useState<Product | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [adjusting, setAdjusting] = useState<Product | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [copyOpen, setCopyOpen] = useState(false)
  const [view, setView] = useState<'products' | 'bundles'>('products')

  const counts = useMemo(() => {
    const active = products.filter((p) => p.active)
    return {
      low: active.filter((p) => stockLevel(p) === 'low').length,
      out: active.filter((p) => stockLevel(p) === 'out').length,
      units: active.reduce((s, p) => s + Math.max(0, p.stock_qty), 0),
      value: active.reduce((s, p) => s + Math.max(0, p.stock_qty) * p.price, 0),
    }
  }, [products])

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    return products.filter((p) => {
      if (stockFilter === 'inactive' ? p.active : !p.active) return false
      if (category && p.category !== category) return false
      if (stockFilter === 'low' && stockLevel(p) !== 'low') return false
      if (stockFilter === 'out' && stockLevel(p) !== 'out') return false
      if (q && !p.name.toLowerCase().includes(q) && !(p.sku ?? '').toLowerCase().includes(q)) return false
      return true
    })
  }, [products, search, category, stockFilter])

  function exportStock() {
    downloadFile(`stock-${localDateKey()}.csv`, toCsv(products.map((p) => ({
      name: p.name, sku: p.sku ?? '', category: p.category, price: p.price, stock_qty: p.stock_qty,
      low_stock_threshold: p.low_stock_threshold, active: p.active ? 'yes' : 'no', stock_value: p.price * p.stock_qty,
    }))))
  }

  const tabs = isAdmin && (
    <div className="grid grid-cols-2 rounded-xl border border-line bg-slate-100 p-1">
      {(['products', 'bundles'] as const).map((v) => (
        <button key={v} type="button" onClick={() => setView(v)}
          className={cx('h-10 rounded-lg px-4 text-sm font-semibold capitalize', view === v ? 'bg-white text-ink shadow-card' : 'text-muted')}>
          {v}
        </button>
      ))}
    </div>
  )

  if (view === 'bundles') return (
    <div className="mx-auto max-w-7xl space-y-4 p-3 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-extrabold tracking-tight">Bundles</h1>
        {tabs}
      </div>
      <BundlesAdmin />
    </div>
  )

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-3 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-extrabold tracking-tight">Products & stock</h1>
        {isAdmin && <Button className="sm:order-last" onClick={() => { setEditing(null); setFormOpen(true) }}>+ Add product</Button>}
        {tabs && <div className="w-full sm:w-auto">{tabs}</div>}
        <div className="no-scrollbar -mx-3 flex w-[calc(100%+1.5rem)] gap-2 overflow-x-auto px-3 sm:mx-0 sm:w-auto sm:px-0">
          <Button size="sm" variant="secondary" className="shrink-0" onClick={exportStock} disabled={!products.length}>Export CSV</Button>
          {isAdmin && <>
            <Button size="sm" variant="secondary" className="shrink-0" onClick={() => setCopyOpen(true)}>Copy from past event</Button>
            <Button size="sm" variant="secondary" className="shrink-0" onClick={() => setImportOpen(true)}>Import CSV</Button>
          </>}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Products" value={String(products.filter((p) => p.active).length)} />
        <Stat label="Units in stock" value={counts.units.toLocaleString('en-US')} />
        <Stat label="Low stock" value={String(counts.low)} tone={counts.low ? 'amber' : undefined} onClick={() => setStockFilter('low')} />
        <Stat label="Out of stock" value={String(counts.out)} tone={counts.out ? 'red' : undefined} onClick={() => setStockFilter('out')} />
      </div>

      <div className="flex flex-wrap gap-2">
        <Input className="w-full sm:min-w-64 sm:flex-1" type="search" placeholder="Search name or SKU…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select className="flex-1 sm:w-auto sm:min-w-44 sm:flex-none" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {categories.map((c) => <option key={c}>{c}</option>)}
        </Select>
        <div className="flex w-full rounded-xl border border-line bg-slate-100 p-1 sm:w-auto [&>button]:flex-1">
          {(['all', 'low', 'out', 'inactive'] as StockFilter[]).map((f) => (
            <button key={f} type="button" onClick={() => setStockFilter(f)}
              className={cx('h-10 rounded-lg px-3 text-sm font-semibold capitalize', stockFilter === f ? 'bg-white text-ink shadow-card' : 'text-muted')}>
              {f === 'out' ? 'Out' : f}
            </button>
          ))}
        </div>
      </div>

      {error && <ErrorBox>Could not load products: {errorMessage(error)}</ErrorBox>}
      {isLoading ? <div className="grid place-items-center p-10 text-teal-700"><Spinner className="size-10" /></div>
        : visible.length === 0 ? (
          <EmptyState title={products.length ? 'No products match' : 'No products yet'}>
            {!products.length && isAdmin && 'Add products one by one, import a CSV file, or use Copy from past event.'}
          </EmptyState>
        ) : (
          <>
          <ul className="space-y-2 md:hidden">
            {visible.map((p) => (
              <li key={p.id} className="rounded-2xl border border-line bg-white p-3.5 shadow-card">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">{p.name}{!p.active && <Badge className="ml-2">inactive</Badge>}</div>
                    <div className="truncate text-xs text-muted">{p.category} · {p.sku ?? 'No SKU'}</div>
                  </div>
                  <div className="text-right font-extrabold tabular-nums">{formatRs(p.price)}</div>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <StockBadge product={p} />
                  {p.allow_oversell && <Badge tone="blue">No-stock sale on</Badge>}
                  {isAdmin && <>
                    <Button size="sm" variant="secondary" className="ml-auto" onClick={() => setAdjusting(p)}>Adjust stock</Button>
                    <Button size="sm" variant="ghost" onClick={() => { setEditing(p); setFormOpen(true) }}>Edit</Button>
                  </>}
                </div>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto rounded-2xl border border-line bg-white shadow-card md:block">
            <table className="w-full min-w-[720px]">
              <thead className="bg-slate-50 text-left text-xs font-semibold tracking-wide text-slate-500 uppercase">
                <tr>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3 text-right">Price</th>
                  <th className="px-4 py-3">Stock</th>
                  {isAdmin && <th className="px-4 py-3 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {visible.map((p) => (
                  <tr key={p.id} className="border-t border-slate-100">
                    <td className="px-4 py-2">
                      <div className="font-semibold">{p.name}</div>
                      <div className="text-xs text-slate-500">{p.sku ?? 'No SKU'}{!p.active && <Badge className="ml-2">inactive</Badge>}</div>
                    </td>
                    <td className="px-4 py-2 text-slate-600">{p.category}</td>
                    <td className="px-4 py-2 text-right font-semibold tabular-nums">{formatRs(p.price)}</td>
                    <td className="px-4 py-2"><span className="flex flex-wrap gap-1.5"><StockBadge product={p} />{p.allow_oversell && <Badge tone="blue">No-stock sale on</Badge>}</span></td>
                    {isAdmin && (
                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        <Button size="sm" variant="secondary" onClick={() => setAdjusting(p)}>Adjust stock</Button>{' '}
                        <Button size="sm" variant="ghost" onClick={() => { setEditing(p); setFormOpen(true) }}>Edit</Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}

      {isAdmin && <p className="text-sm text-slate-500">Stock value at sale price: {formatRs(counts.value)}</p>}

      <ProductFormDialog open={formOpen} product={editing} categories={categories} onClose={() => setFormOpen(false)} />
      <StockAdjustDialog product={adjusting} onClose={() => setAdjusting(null)} />
      <CsvImportDialog open={importOpen} onClose={() => setImportOpen(false)} />
      {isAdmin && <CopyCatalogDialog open={copyOpen} onClose={() => setCopyOpen(false)} />}
    </div>
  )
}

function Stat({ label, value, tone, onClick }: { label: string; value: string; tone?: 'amber' | 'red'; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={!onClick}
      className={cx('rounded-2xl border bg-white p-3 text-left shadow-card sm:p-4', onClick && 'hover:border-slate-400',
        tone === 'amber' ? 'border-amber-300' : tone === 'red' ? 'border-rose-300' : 'border-line')}>
      <div className="text-xs font-medium text-muted sm:text-sm">{label}</div>
      <div className={cx('text-xl font-extrabold tabular-nums sm:text-2xl', tone === 'amber' && 'text-amber-700', tone === 'red' && 'text-rose-700')}>{value}</div>
    </button>
  )
}
