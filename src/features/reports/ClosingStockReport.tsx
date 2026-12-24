import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../lib/supabase'
import { Button, ErrorBox, Spinner } from '../../components/ui'
import { errorMessage } from '../../lib/errors'
import { formatRs } from '../../lib/money'
import { downloadFile, toCsv } from '../../lib/csv'
import { formatDateTime, localDateKey } from '../../lib/time'

interface Row {
  product_id: string; name: string; sku: string | null; category: string; price: number
  received: number; sold: number; trial: number; damaged: number; gift: number; missing: number; returned: number; left_now: number
}
const COLS = [
  ['received', 'Received'], ['sold', 'Sold'], ['trial', 'Trials'], ['damaged', 'Damaged'],
  ['gift', 'Gifts / FOC'], ['missing', 'Missing'], ['returned', 'Returned'], ['left_now', 'Left now'],
] as const
type NumKey = (typeof COLS)[number][0]

/** Where every unit went: received, sold, and the end-of-event count (trials, damaged, gifts, missing, returned). */
export function ClosingStockReport({ eventId, eventName, period }: { eventId: string | null; eventName: string; period: string }) {
  const q = useQuery({
    queryKey: ['stock', 'closing-report', eventId],
    enabled: Boolean(eventId),
    queryFn: async () => {
      const { data, error } = await supabase.rpc('closing_stock_report', { p_event: eventId })
      if (error) throw error
      return (data as Row[]).map((r) => ({ ...r, price: Number(r.price) }))
    },
  })
  const rows = (q.data ?? []).filter((r) => COLS.some(([k]) => r[k] !== 0))
  const sum = (k: NumKey) => rows.reduce((t, r) => t + r[k], 0)
  const value = (k: NumKey) => rows.reduce((t, r) => t + r[k] * r.price, 0)
  const counted = rows.some((r) => r.trial + r.damaged + r.gift + r.missing + r.returned > 0)
  const notCounted = rows.reduce((t, r) => t + Math.max(0, r.left_now), 0)

  function exportCsv() {
    downloadFile(`closing_stock_${eventName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')}_${localDateKey()}.csv`, toCsv([
      ...rows.map((r) => ({
        product: r.name, sku: r.sku ?? '', category: r.category, price: r.price,
        received: r.received, sold: r.sold, trials: r.trial, damaged: r.damaged, gifts_foc: r.gift, missing: r.missing, returned: r.returned, left_now: r.left_now,
        trials_value: r.trial * r.price, damaged_value: r.damaged * r.price, gifts_value: r.gift * r.price, missing_value: r.missing * r.price, returned_value: r.returned * r.price,
      })),
      {
        product: 'TOTAL', sku: '', category: '', price: '',
        received: sum('received'), sold: sum('sold'), trials: sum('trial'), damaged: sum('damaged'), gifts_foc: sum('gift'), missing: sum('missing'), returned: sum('returned'), left_now: sum('left_now'),
        trials_value: value('trial'), damaged_value: value('damaged'), gifts_value: value('gift'), missing_value: value('missing'), returned_value: value('returned'),
      },
    ]))
  }

  function printSheet() {
    const w = window.open('', '_blank')
    if (!w) return
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
    const th = COLS.map(([, l]) => `<th>${l}</th>`).join('')
    const body = rows.map((r) => `<tr><td>${esc(r.name)}<small>${esc(r.category)}${r.sku ? ' · ' + esc(r.sku) : ''}</small></td>${COLS.map(([k]) => `<td>${r[k] || ''}</td>`).join('')}</tr>`).join('')
    const foot = `<tr><td>Total units</td>${COLS.map(([k]) => `<td>${sum(k)}</td>`).join('')}</tr>
      <tr><td>Value at sale price</td>${COLS.map(([k]) => `<td>${k === 'received' || k === 'left_now' ? '' : formatRs(value(k))}</td>`).join('')}</tr>`
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Closing stock · ${esc(eventName)}</title><style>
      @page { size: A4; margin: 12mm }
      body { font: 11px/1.35 system-ui, sans-serif; color: #111 }
      h1 { font-size: 18px; margin: 0 } p { margin: 2px 0 10px; color: #555 }
      table { width: 100%; border-collapse: collapse } th, td { border: 1px solid #bbb; padding: 4px 6px; text-align: right }
      th:first-child, td:first-child { text-align: left } th { background: #f1f3f5 } small { display: block; color: #777; font-size: 9px }
      tfoot td { font-weight: 700; background: #f8f9fa }
      .sign { display: flex; gap: 24px; margin-top: 40px } .sign div { flex: 1; border-top: 1px solid #333; padding-top: 4px }
    </style></head><body>
      <h1>Closing stock — ${esc(eventName)}</h1>
      <p>${esc(period)} · printed ${esc(formatDateTime(new Date().toISOString()))}</p>
      <table><thead><tr><th>Product</th>${th}</tr></thead><tbody>${body}</tbody><tfoot>${foot}</tfoot></table>
      <div class="sign"><div>Counted by</div><div>Store received by</div><div>Date</div></div>
      <script>window.onload = () => window.print()</script>
    </body></html>`)
    w.document.close()
  }

  return (
    <section id="closing-stock" className="space-y-3 rounded-2xl border border-line bg-white p-4 shadow-card sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg font-bold">Closing stock</h2>
        <Button size="sm" variant="secondary" disabled={!rows.length} onClick={exportCsv}>Download CSV</Button>
        <Button size="sm" variant="secondary" disabled={!rows.length} onClick={printSheet}>Print sheet</Button>
      </div>
      <p className="text-xs text-muted">To print on A4, open the app in normal Chrome (not the direct-print shortcut, which sends everything to the receipt printer) and choose your A4 printer.</p>
      <p className="text-xs text-muted">Sold is after customer returns. Damaged includes items customers returned damaged. Returned means sent back to your store.</p>
      {q.isLoading ? <Spinner /> : q.error ? <ErrorBox>{errorMessage(q.error)}</ErrorBox> : <>
        {(!counted || notCounted > 0) && (
          <p className="rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-900">
            Closing count not done yet{notCounted ? ` — ${notCounted} units still in stock` : ''}. Do it from Events → Close event.
          </p>
        )}
        {counted && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {(['trial', 'damaged', 'gift', 'missing', 'returned'] as const).map((k) => (
              <div key={k} className="rounded-xl border border-line bg-slate-50 px-3 py-2">
                <div className="text-xs font-medium text-muted">{COLS.find((c) => c[0] === k)![1]}</div>
                <div className="text-lg font-extrabold tabular-nums">{sum(k)}</div>
                <div className="text-xs text-muted tabular-nums">{formatRs(value(k))}</div>
              </div>
            ))}
          </div>
        )}
        {rows.length > 0 && <>
          <ul className="space-y-2 md:hidden">
            {rows.map((r) => (
              <li key={r.product_id} className="rounded-xl border border-line p-3 text-sm">
                <div className="font-semibold">{r.name}</div>
                <div className="mt-1 grid grid-cols-4 gap-x-2 gap-y-1 text-xs tabular-nums">
                  {COLS.map(([k, l]) => <span key={k} className="text-muted">{l} <b className="text-ink">{r[k]}</b></span>)}
                </div>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto rounded-xl border border-line md:block">
            <table className="w-full text-right text-sm tabular-nums">
              <thead className="bg-slate-50 text-xs font-semibold tracking-wide text-slate-500 uppercase">
                <tr><th className="px-3 py-2 text-left">Product</th>{COLS.map(([k, l]) => <th key={k} className="px-3 py-2">{l}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.product_id} className="border-t border-slate-100">
                    <td className="px-3 py-1.5 text-left"><div className="font-semibold">{r.name}</div><div className="text-xs text-muted">{r.category}</div></td>
                    {COLS.map(([k]) => <td key={k} className="px-3 py-1.5">{r[k] || <span className="text-slate-300">0</span>}</td>)}
                  </tr>
                ))}
                <tr className="border-t-2 border-slate-300 font-bold">
                  <td className="px-3 py-2 text-left">Total</td>{COLS.map(([k]) => <td key={k} className="px-3 py-2">{sum(k)}</td>)}
                </tr>
              </tbody>
            </table>
          </div>
        </>}
      </>}
    </section>
  )
}
