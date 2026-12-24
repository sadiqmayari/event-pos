import { supabase } from '../../lib/supabase'
import { toAppError, type AppError } from '../../lib/errors'
import { getDeviceId } from '../../lib/device'
import { userTimeZone } from '../../lib/time'
import type { CartLine, Discount, Totals } from '../../lib/pricing'
import { isCashless, type PaymentMethod, type Sale, type SaleItem } from '../../lib/types'
import { setNetworkDown } from '../offline/outbox'
import { getCachedEvent } from '../events/useEvents'

export interface PaymentInput {
  method: PaymentMethod
  cashReceived: number | null
  cardAmount: number | null
  qrAmount: number | null
  cardRef: string
}

export interface StockShortage { product_id: string; name: string; requested: number; available: number }
export interface PriceChange { product_id: string; bundle_id?: string; name: string; old_price: number; new_price: number }

export type SubmitResult =
  | { ok: true; sale: Sale }
  | { ok: false; error: AppError; shortages?: StockShortage[]; priceChanges?: PriceChange[] }

export function buildPayload(saleId: string, lines: CartLine[], billDiscount: Discount | null, pay: PaymentInput,
  extra: { offline?: boolean; temp_no?: string } = {}) {
  return {
    id: saleId,
    offline: extra.offline ?? false,
    // the event this till is selling in; an offline sale keeps it even if the event closes before it syncs
    event_id: getCachedEvent()?.id ?? null,
    temp_no: extra.temp_no ?? null as string | null,
    device_id: getDeviceId(),
    client_created_at: new Date().toISOString(),
    client_tz: userTimeZone,
    items: lines.map((l) => l.bundle ? {
      // the server expands a bundle into its products; components are kept for offline stock counting
      bundle_id: l.product_id, qty: l.qty, unit_price: l.unit_price,
      components: l.bundle.components.map((c) => ({ product_id: c.product_id, qty: c.qty })),
    } : ({
      product_id: l.product_id,
      qty: l.qty,
      unit_price: l.unit_price,
      discount_type: l.discount?.value ? l.discount.type : null,
      discount_value: l.discount?.value ? l.discount.value : null,
      discount_reason_id: l.discount?.value ? l.discount.reasonId ?? null : null,
      discount_note: l.discount?.value ? l.discount.note ?? null : null,
    })),
    bill_discount_type: billDiscount?.value ? billDiscount.type : null,
    bill_discount_value: billDiscount?.value ? billDiscount.value : null,
    bill_discount_reason_id: billDiscount?.value ? billDiscount.reasonId ?? null : null,
    bill_discount_note: billDiscount?.value ? billDiscount.note ?? null : null,
    payment_method: pay.method,
    cash_received: isCashless(pay.method) ? null : pay.cashReceived,
    card_amount: pay.method === 'split' ? pay.cardAmount : null,
    qr_amount: pay.method === 'qr_cash' ? pay.qrAmount : null,
    card_ref: pay.method === 'cash' ? null : pay.cardRef.trim() || null,
  }
}

/**
 * Sends the sale and waits for the database to confirm it.
 * Only a successful reply means the sale is saved. A network error or timeout is ambiguous:
 * retry with the SAME sale id — the server returns the existing sale instead of making a second one.
 */
export async function submitSale(payload: ReturnType<typeof buildPayload>, timeoutMs = 20_000): Promise<SubmitResult> {
  try {
    const { data, error } = await supabase.rpc('create_sale', { p: payload }).abortSignal(AbortSignal.timeout(timeoutMs))
    if (error) {
      const e = toAppError(error)
      setNetworkDown(e.code === 'NETWORK')
      return withDetails(e)
    }
    setNetworkDown(false)
    if (!data) return { ok: false, error: { code: 'UNKNOWN', message: 'The server did not confirm the sale.' } }
    return { ok: true, sale: data as Sale }
  } catch (err) {
    const e = toAppError(err)
    if (e.code === 'NETWORK') setNetworkDown(true)
    return { ok: false, error: e }
  }
}

/** The sale as the server would record it — used for the receipt of an offline (queued) sale. */
export function buildLocalSale(payload: ReturnType<typeof buildPayload>, totals: Totals, cashier: { id: string; name: string }, billReasonName?: string): Sale {
  const now = payload.client_created_at
  const method = payload.payment_method
  const card = method === 'card' ? totals.total : method === 'split' ? payload.card_amount ?? 0 : 0
  const qr = method === 'qr' ? totals.total : method === 'qr_cash' ? payload.qr_amount ?? 0 : 0
  const cash = totals.total - card - qr
  const received = isCashless(payload.payment_method) ? null : payload.cash_received ?? cash
  const items: SaleItem[] = []
  for (const l of totals.lines) {
    if (l.bundle) { items.push(...expandBundle(l, items.length)); continue }
    items.push({
      id: items.length + 1, product_id: l.product_id, name: l.name, sku: l.sku, category: null, unit_price: l.unit_price, qty: l.qty,
      discount_type: l.discountAmount > 0 ? l.discount!.type : null, discount_value: l.discountAmount > 0 ? l.discount!.value : null,
      discount_amount: l.discountAmount, line_total: l.lineTotal,
      discount_reason_name: l.discountAmount > 0 ? l.discount?.reasonName ?? null : null, discount_note: l.discountAmount > 0 ? l.discount?.note ?? null : null,
    })
  }
  const gross = items.reduce((t, i) => t + i.unit_price * i.qty, 0)
  const lineDisc = items.reduce((t, i) => t + i.discount_amount, 0)
  return {
    id: payload.id, event_id: payload.event_id ?? undefined, event_name: getCachedEvent()?.name ?? null,
    invoice_no: 0, temp_no: payload.temp_no, device_id: payload.device_id,
    created_at: now, client_created_at: now, client_tz: payload.client_tz,
    cashier_id: cashier.id, cashier_name: cashier.name,
    subtotal: gross, line_discount_total: lineDisc,
    bill_discount_type: totals.billDiscountAmount > 0 ? payload.bill_discount_type : null,
    bill_discount_value: totals.billDiscountAmount > 0 ? payload.bill_discount_value : null,
    bill_discount_amount: totals.billDiscountAmount, total: totals.total,
    bill_discount_reason_name: totals.billDiscountAmount > 0 ? billReasonName ?? null : null,
    payment_method: payload.payment_method, cash_amount: cash, card_amount: card, qr_amount: qr,
    cash_received: received, change_due: received == null ? 0 : Math.max(0, received - cash), card_ref: payload.card_ref,
    items_count: items.reduce((t, i) => t + i.qty, 0), status: 'completed', voided_at: null, voided_by: null, voided_by_name: null, void_reason: null,
    synced_from_offline: true, items,
  }
}

/** Same split as the server: bundle price shared over its items by list value, remainder on the last. */
function expandBundle(l: Totals['lines'][number], startId: number): SaleItem[] {
  const comps = [...l.bundle!.components].sort((a, b) => a.unit_price * a.qty - b.unit_price * b.qty || a.product_id.localeCompare(b.product_id))
  const list = comps.reduce((t, c) => t + c.unit_price * c.qty * l.qty, 0)
  const total = l.lineTotal
  const lineId = crypto.randomUUID()
  let left = total
  return comps.map((c, i) => {
    const g = c.unit_price * c.qty * l.qty
    const lt = i === comps.length - 1 ? left : list ? Math.round((total * g) / list) : 0
    left -= lt
    return {
      id: startId + i + 1, product_id: c.product_id, name: c.name, sku: null, category: null, unit_price: c.unit_price, qty: c.qty * l.qty,
      discount_type: 'amount', discount_value: g - lt, discount_amount: g - lt, line_total: lt, discount_reason_name: 'Bundle', discount_note: null,
      bundle_id: l.product_id, bundle_name: l.name, bundle_line_id: lineId, bundle_price: l.unit_price, bundle_qty: l.qty,
    }
  })
}

function withDetails(error: AppError): SubmitResult {
  let parsed: unknown
  try { parsed = error.details ? JSON.parse(error.details) : undefined } catch { parsed = undefined }
  if (error.code === 'INSUFFICIENT_STOCK') return { ok: false, error, shortages: (parsed as StockShortage[]) ?? [] }
  if (error.code === 'PRICE_CHANGED') return { ok: false, error, priceChanges: (parsed as PriceChange[]) ?? [] }
  return { ok: false, error }
}

const LAST_SALE_KEY = 'event-pos-last-sale'
export function rememberLastSale(sale: Sale) {
  localStorage.setItem(LAST_SALE_KEY, JSON.stringify(sale))
}
export function getLastSale(): Sale | null {
  try { return JSON.parse(localStorage.getItem(LAST_SALE_KEY) ?? 'null') as Sale | null } catch { return null }
}
