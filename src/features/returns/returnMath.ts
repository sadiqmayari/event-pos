import type { Sale, SaleReturn } from '../../lib/types'

/** One thing on an invoice that can be returned: a product line, or a whole bundle. */
export interface ReturnLine {
  key: string
  name: string
  detail: string | null
  sold: number
  left: number
  ref: { sale_item_id: number } | { bundle_line_id: string }
  /** what each unit is made of: sale item and pieces per unit */
  parts: { id: number; per: number }[]
}

export function returnLines(sale: Sale, returns: SaleReturn[]): ReturnLine[] {
  const back = returnedByItem(returns)
  const out = new Map<string, ReturnLine>()
  for (const i of sale.items ?? []) {
    const gone = back.get(i.id) ?? 0
    if (!i.bundle_line_id) {
      out.set(`i${i.id}`, { key: `i${i.id}`, name: i.name, detail: null, sold: i.qty, left: i.qty - gone, ref: { sale_item_id: i.id }, parts: [{ id: i.id, per: 1 }] })
      continue
    }
    const n = i.bundle_qty ?? 1
    const per = i.qty / n
    const b = out.get(i.bundle_line_id)
    if (b) {
      b.detail += `, ${per} x ${i.name}`
      b.parts.push({ id: i.id, per })
    } else {
      out.set(i.bundle_line_id, {
        key: i.bundle_line_id, name: `${i.bundle_name ?? 'Bundle'} (bundle)`, detail: `${per} x ${i.name}`, sold: n, left: n - gone / per,
        ref: { bundle_line_id: i.bundle_line_id }, parts: [{ id: i.id, per }],
      })
    }
  }
  return [...out.values()]
}

function returnedByItem(returns: SaleReturn[]) {
  const m = new Map<number, number>()
  for (const r of returns) for (const i of r.items) m.set(i.sale_item_id, (m.get(i.sale_item_id) ?? 0) + i.qty)
  return m
}

/** Refund for returning `now` units per line: same sum as the server (share of what was paid, after all discounts). */
export function refundFor(sale: Sale, returns: SaleReturn[], lines: ReturnLine[], now: Record<string, number>): number {
  const back = returnedByItem(returns)
  for (const l of lines) for (const p of l.parts) if (now[l.key]) back.set(p.id, (back.get(p.id) ?? 0) + p.per * now[l.key])
  const items = sale.items ?? []
  const sub = items.reduce((t, i) => t + i.line_total, 0)
  if (!sub) return 0
  const value = items.reduce((t, i) => t + (i.line_total * (back.get(i.id) ?? 0)) / i.qty, 0)
  // the tiny nudge keeps exact halves rounding up in spite of floating point, as the server does
  return Math.max(0, Math.round((sale.total * value) / sub + 1e-7) - returns.reduce((t, r) => t + r.total, 0))
}
