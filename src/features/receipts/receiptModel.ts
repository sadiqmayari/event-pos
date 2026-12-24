import { formatRs } from '../../lib/money'
import { formatDateTime } from '../../lib/time'
import { isCashless, isPartCash, REFUND_LABEL, type Sale, type SaleReturn, type Settings } from '../../lib/types'
import { getCachedEvent } from '../events/useEvents'

export interface ReceiptRow { label: string; value: string; bold?: boolean; big?: boolean }
export interface ReceiptItem {
  name: string
  detail: string
  total: string
  discount?: string
  /** bundle only: component lines printed indented under the bundle */
  components?: string[]
  lineTotal?: number
  saving?: number
}

/** Everything printed on a receipt, independent of how it is printed. */
export interface ReceiptDoc {
  logo: string | null
  title: string
  headerLines: string[]
  invoiceLabel: string
  meta: ReceiptRow[]
  items: ReceiptItem[]
  totals: ReceiptRow[]
  payments: ReceiptRow[]
  footerLines: string[]
  banner: string | null // e.g. "*** VOID ***" or "REPRINT"
  /** cashier name printed large in a box at the very bottom */
  servedBy: string
}

/** Slip for a customer return: which invoice it came from, what came back and the refund. */
export function buildReturnSlip(r: SaleReturn, settings: Settings, opts: { reprint?: boolean } = {}): ReceiptDoc {
  const items: (ReceiptItem & { sum: number })[] = []
  const bundles = new Map<string, ReceiptItem & { sum: number }>()
  for (const i of r.items) {
    const state = i.damaged ? 'Damaged' : undefined
    if (i.bundle_line_id) {
      const key = `${i.bundle_line_id}${i.damaged}`
      let b = bundles.get(key)
      if (!b) {
        b = { name: `${i.bundle_name ?? 'Bundle'} (bundle)`, detail: `${i.bundle_qty ?? 1} returned`, total: '', discount: state, components: [], sum: 0 }
        bundles.set(key, b); items.push(b)
      }
      b.components!.push(`${i.qty} x ${i.name}`)
      b.sum += i.amount
    } else {
      items.push({ name: i.name, detail: `${i.qty} returned`, total: '', discount: state, sum: i.amount })
    }
  }
  return {
    logo: settings.logo_data_url,
    title: r.event_name ?? getCachedEvent()?.name ?? settings.event_name,
    headerLines: splitLines(settings.receipt_header),
    invoiceLabel: `Return R-${r.return_no}`,
    meta: [
      { label: 'From invoice', value: `#${r.invoice_no}`, bold: true },
      { label: 'Date', value: formatDateTime(r.created_at) },
    ],
    items: items.map(({ sum, ...i }) => ({ ...i, total: formatRs(sum) })),
    totals: [{ label: 'REFUND', value: formatRs(r.total), bold: true, big: true }],
    payments: [{ label: `Paid back by ${REFUND_LABEL[r.refund_method].toLowerCase()}${r.refund_ref ? ` (${r.refund_ref})` : ''}`, value: formatRs(r.total) }],
    footerLines: [`Reason: ${r.reason}`],
    servedBy: (r.created_by_name ?? '').trim().toUpperCase(),
    banner: opts.reprint ? 'RETURN - REPRINT' : 'RETURN',
  }
}

const splitLines = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)

export function buildReceipt(sale: Sale, settings: Settings, opts: { reprint?: boolean; test?: boolean } = {}): ReceiptDoc {
  // Bundle components share a bundle_line_id: print them as one bundle line
  // at the bundle price, with the components indented underneath.
  const items: ReceiptItem[] = []
  const bundleIndex = new Map<string, number>()
  let bundleSaving = 0
  for (const i of sale.items ?? []) {
    if (i.bundle_line_id) {
      bundleSaving += i.discount_amount
      const at = bundleIndex.get(i.bundle_line_id)
      const comp = `${i.qty} x ${i.name}`
      if (at == null) {
        bundleIndex.set(i.bundle_line_id, items.length)
        items.push({
          name: `${i.bundle_name ?? 'Bundle'} (bundle)`,
          detail: `${i.bundle_qty ?? 1} x ${formatRs(i.bundle_price ?? 0)}`,
          total: '',
          lineTotal: i.line_total,
          saving: i.discount_amount,
          components: [comp],
        })
      } else {
        const b = items[at]
        b.lineTotal = (b.lineTotal ?? 0) + i.line_total
        b.saving = (b.saving ?? 0) + i.discount_amount
        b.components!.push(comp)
      }
      continue
    }
    items.push({
      name: i.name,
      detail: `${i.qty} x ${formatRs(i.unit_price)}`,
      total: formatRs(i.line_total),
      discount: i.discount_amount > 0
        ? `${i.discount_reason_name ?? (i.discount_type === 'percent' ? `${Number(i.discount_value)}% off` : 'Discount')}  -${formatRs(i.discount_amount)}`
        : undefined,
    })
  }
  for (const it of items) {
    if (!it.components) continue
    it.total = formatRs(it.lineTotal ?? 0)
    if ((it.saving ?? 0) > 0) it.discount = `You save ${formatRs(it.saving!)}`
  }

  // Bundle savings are already inside the bundle price, so the subtotal
  // starts from bundle prices and "Item discounts" covers only real discounts.
  const itemDiscounts = sale.line_discount_total - bundleSaving
  const totals: ReceiptRow[] = [{ label: `Subtotal (${sale.items_count} item${sale.items_count === 1 ? '' : 's'})`, value: formatRs(sale.subtotal - bundleSaving) }]
  if (itemDiscounts > 0) totals.push({ label: 'Item discounts', value: `-${formatRs(itemDiscounts)}` })
  if (sale.bill_discount_amount > 0) {
    const pct = sale.bill_discount_type === 'percent' ? ` (${Number(sale.bill_discount_value)}%)` : ''
    totals.push({ label: `Bill discount${sale.bill_discount_reason_name ? ` ${sale.bill_discount_reason_name}` : ''}${pct}`, value: `-${formatRs(sale.bill_discount_amount)}` })
  }
  totals.push({ label: 'TOTAL', value: formatRs(sale.total), bold: true, big: true })

  const payments: ReceiptRow[] = []
  if (!isCashless(sale.payment_method)) {
    payments.push({ label: isPartCash(sale.payment_method) ? 'Cash part' : 'Cash', value: formatRs(sale.cash_amount) })
  }
  if (sale.card_amount > 0) {
    payments.push({ label: `Card${sale.card_ref ? ` (${sale.card_ref})` : ''}`, value: formatRs(sale.card_amount) })
  }
  if ((sale.qr_amount ?? 0) > 0) {
    payments.push({ label: `QR${sale.card_ref ? ` (${sale.card_ref})` : ''}`, value: formatRs(sale.qr_amount ?? 0) })
  }
  if (!isCashless(sale.payment_method) && sale.cash_received != null) {
    payments.push({ label: 'Cash received', value: formatRs(sale.cash_received) })
    payments.push({ label: 'Change', value: formatRs(sale.change_due), bold: true })
  }

  const isTemp = !sale.invoice_no && sale.temp_no
  return {
    logo: settings.logo_data_url,
    title: sale.event_name ?? getCachedEvent()?.name ?? settings.event_name,
    headerLines: splitLines(settings.receipt_header),
    invoiceLabel: isTemp ? `Receipt ${sale.temp_no}` : `Invoice #${sale.invoice_no}`,
    meta: [
      { label: 'Date', value: formatDateTime(sale.client_created_at ?? sale.created_at) },
      { label: 'Cashier', value: sale.cashier_name },
      ...(isTemp ? [{ label: 'Status', value: 'Saved offline - pending' }] : []),
    ],
    items,
    totals,
    payments,
    footerLines: splitLines(settings.receipt_footer),
    servedBy: (sale.cashier_name || '').trim().toUpperCase(),
    banner: opts.test ? 'TEST PRINT' : sale.status === 'voided' ? '*** VOID ***' : sale.adjusted_at ? 'CORRECTED' : opts.reprint ? 'REPRINT' : null,
  }
}
