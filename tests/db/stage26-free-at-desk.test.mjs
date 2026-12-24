import fs from 'node:fs'
import path from 'node:path'
import { REPO, setup, as, expectErr, expectOk, check, summary, ADMIN, CASHIER } from './harness.mjs'

const db = await setup()
const val = async (who, sql, p) => (await as(db, who, sql, p)).rows[0].s
const sell = (extra) => val(CASHIER, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({ id: crypto.randomUUID(), payment_method: 'cash', ...extra })])
const P = (await db.query(`select id, price::int from public.products where event_id = public.current_event_id() and stock_qty > 15 and price > 150 order by name limit 1`)).rows[0]
const T = 2 * P.price
const items = [{ product_id: P.id, qty: 2 }]
const foc = (await db.query(`insert into public.discount_reasons (name, kind, applies_to) values ('FOC test', 'free', 'both') returning id`)).rows[0].id
const adjust = (id, bill, lines = []) => val(ADMIN, `select public.adjust_sale_discounts($1, $2::jsonb, $3::jsonb) as s`, [id, JSON.stringify(lines), bill && JSON.stringify(bill)])
const FREE = { reason_id: foc, type: 'percent', value: null, note: 'Foc AG' }
const waiting = async (id) => (await val(ADMIN, `select public.handover_board() as s`)).pending.some((x) => x.id === id)
const stock = async () => (await db.query(`select stock_qty n from public.products where id = $1`, [P.id])).rows[0].n
const drawer = async () => { const d = await val(ADMIN, `select public.expected_cash((now() at time zone 'UTC')::date, 'UTC') as s`); return [d.expected, d.waiting] }

const a = await sell({ cash_received: T + 500, items })
const before = await stock()
check('waits for its cash first', await waiting(a.id) && (await drawer()).join() === `0,${T}`)
const f = await expectOk('FOC on the whole bill', () => adjust(a.id, FREE))
check('Rs 0, same number, nothing received and no change', f.total === 0 && f.cash_amount === 0 && f.invoice_no === a.invoice_no && f.cash_received === 0 && f.change_due === 0, JSON.stringify(f))
check('discount, reason and note are kept', f.bill_discount_amount === T && f.bill_discount_reason_name === 'FOC test' && f.bill_discount_note === 'Foc AG' && f.original_total === T && f.adjusted_by_name === 'Ayesha Admin')
check('leaves the waiting list; cash count unchanged', !(await waiting(a.id)) && (await drawer()).join() === '0,0')
const row = (await as(db, ADMIN, `select * from public.cashier_summary((now() at time zone 'UTC')::date, 'UTC')`)).rows.find((r) => r.cashier_id === CASHIER)
check('cashier owes nothing', Number(row.outstanding) === 0)
check('items stay sold', (await stock()) === before && f.items.length === 1)

const b = await sell({ items })
const it = (await db.query(`select id from public.sale_items where sale_id = $1`, [b.id])).rows[0].id
check('free by item discount too', (await adjust(b.id, null, [{ sale_item_id: it, ...FREE }])).total === 0)
const c = await sell({ items })
const part = await adjust(c.id, { custom: true, type: 'amount', value: 10 })
check('a normal discount works as before', part.cash_amount === T - 10 && part.change_due === 10 && await waiting(c.id))

for (const [name, pay] of [['cash + card', { payment_method: 'split', card_amount: 100 }], ['QR + cash', { payment_method: 'qr_cash', qr_amount: 100 }]]) {
  const s = await sell({ ...pay, items })
  await expectErr(`${name}: free is still refused`, /BELOW_CARD_PART/, () => adjust(s.id, FREE))
  await expectErr(`${name}: down to exactly the paid part is refused`, /BELOW_CARD_PART/, () => adjust(s.id, { custom: true, type: 'amount', value: T - 100 }))
}
const d = await sell({ items })
await expectErr('cashier cannot', /NOT_AUTHORIZED/, () => as(db, CASHIER, `select public.adjust_sale_discounts($1, '[]'::jsonb, $2::jsonb)`, [d.id, JSON.stringify(FREE)]))
check('cash + card + QR = total everywhere', (await db.query(`select bool_and(cash_amount + card_amount + qr_amount = total) ok from public.sales`)).rows[0].ok)
await expectOk('a free invoice can be voided', () => as(db, ADMIN, `select public.void_sale($1, 'x')`, [a.id]))
await expectOk('migration runs again', () => db.exec(fs.readFileSync(path.join(REPO, 'migrations', '026_free_at_desk.sql'), 'utf8')))
summary()
