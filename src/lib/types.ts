export type Role = 'cashier' | 'admin'

export interface Profile {
  id: string
  email: string | null
  full_name: string
  role: Role
  active: boolean
  can_discount?: boolean
  can_collect?: boolean
  created_at: string
}

export interface EventRow {
  id: string
  name: string
  start_date: string | null
  days: number
  status: 'open' | 'closed'
  opening_float: number
  /** cash counts as collected when its invoice is marked received (migration 024); false = older events with lump sums */
  cash_by_invoice?: boolean
  last_invoice_no: number
  opened_at: string
  opened_by_name: string | null
  closed_at: string | null
  closed_by_name: string | null
  close_summary: Record<string, unknown> | null
}

export interface Product {
  id: string
  event_id: string
  name: string
  sku: string | null
  category: string
  price: number
  stock_qty: number
  low_stock_threshold: number
  active: boolean
  /** may be sold with no stock left (migration 019; missing in older cached lists) */
  allow_oversell?: boolean
  created_at: string
  updated_at: string
}

export type StockMovementType = 'initial' | 'import' | 'adjustment' | 'sale' | 'void' | 'closing' | 'return'
export type ClosingCategory = 'trial' | 'damaged' | 'gift' | 'missing' | 'returned'

export interface StockMovement {
  id: number
  product_id: string
  delta: number
  qty_after: number
  type: StockMovementType
  reason: string | null
  sale_id: string | null
  user_id: string | null
  created_at: string
  closing_category?: ClosingCategory | null
}

export interface Settings {
  id: 1
  event_name: string
  event_start_date: string | null
  event_days: number
  receipt_header: string
  receipt_footer: string
  opening_float: number
  logo_data_url: string | null
  updated_at: string
}

export type StockLevel = 'ok' | 'low' | 'out'

export function stockLevel(p: Pick<Product, 'stock_qty' | 'low_stock_threshold'>): StockLevel {
  if (p.stock_qty <= 0) return 'out'
  if (p.stock_qty <= p.low_stock_threshold) return 'low'
  return 'ok'
}

export type PaymentMethod = 'cash' | 'card' | 'qr' | 'split' | 'qr_cash'
export const PAYMENT_LABEL: Record<PaymentMethod, string> = { cash: 'Cash', card: 'Card', qr: 'QR', split: 'Cash + Card', qr_cash: 'QR + Cash' }
/** Paid in full without cash: nothing received, no change, nothing to hand in. */
export const isCashless = (m: PaymentMethod) => m === 'card' || m === 'qr'
/** Part by card or QR, the rest in cash. */
export const isPartCash = (m: string) => m === 'split' || m === 'qr_cash'

export interface SaleItem {
  id: number
  product_id: string
  name: string
  sku: string | null
  category: string | null
  unit_price: number
  qty: number
  discount_type: 'amount' | 'percent' | null
  discount_value: number | null
  discount_amount: number
  line_total: number
  discount_reason_id?: string | null
  discount_reason_name?: string | null
  discount_note?: string | null
  bundle_id?: string | null
  bundle_name?: string | null
  bundle_line_id?: string | null
  bundle_price?: number | null
  bundle_qty?: number | null
}

/** How the money goes back on a return. */
export type RefundMethod = 'cash' | 'bank'
export const REFUND_LABEL: Record<RefundMethod, string> = { cash: 'Cash', bank: 'Bank transfer' }

export interface SaleReturnItem {
  id: number
  sale_item_id: number
  product_id: string
  name: string
  qty: number
  amount: number
  damaged: boolean
  bundle_line_id: string | null
  bundle_name: string | null
  /** bundles returned (every item of the bundle carries it) */
  bundle_qty: number | null
}
/** A customer return (R-1 …), linked to the invoice it came from. */
export interface SaleReturn {
  id: string
  event_id: string
  event_name?: string | null
  return_no: number
  sale_id: string
  invoice_no: number
  total: number
  refund_method: RefundMethod
  refund_ref: string | null
  reason: string
  items_count: number
  created_by_name: string | null
  created_at: string
  items: SaleReturnItem[]
}

export interface BundleItem { product_id: string; qty: number }
export interface Bundle {
  id: string
  event_id: string
  name: string
  sku: string | null
  price: number
  active: boolean
  bundle_items: BundleItem[]
}

export interface DiscountReason {
  id: string
  name: string
  kind: 'free' | 'percent' | 'amount'
  default_value: number | null
  max_value: number | null
  applies_to: 'line' | 'bill' | 'both'
  active: boolean
}

export interface Sale {
  id: string
  event_id?: string
  event_name?: string | null
  invoice_no: number
  temp_no: string | null
  device_id: string | null
  created_at: string
  client_created_at: string | null
  client_tz: string | null
  cashier_id: string
  cashier_name: string
  subtotal: number            // gross, before discounts
  line_discount_total: number
  bill_discount_type: 'amount' | 'percent' | null
  bill_discount_value: number | null
  bill_discount_amount: number
  bill_discount_reason_id?: string | null
  bill_discount_reason_name?: string | null
  bill_discount_note?: string | null
  total: number
  payment_method: PaymentMethod
  cash_amount: number
  card_amount: number
  /** migration 020; missing in sales saved on a device before it */
  qr_amount?: number
  cash_received: number | null
  change_due: number
  card_ref: string | null
  items_count: number
  status: 'completed' | 'voided'
  voided_at: string | null
  voided_by: string | null
  voided_by_name: string | null
  void_reason: string | null
  cash_received_at?: string | null
  cash_received_by_name?: string | null
  adjusted_at?: string | null
  adjusted_by_name?: string | null
  original_total?: number | null
  synced_from_offline: boolean
  /** migration 023: customer returns made against this invoice */
  returns_count?: number
  returned_total?: number
  items?: SaleItem[]
}
