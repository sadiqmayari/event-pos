import fs from 'node:fs'
import path from 'node:path'
import { REPO, setup, as, expectErr, expectOk, check, summary, ADMIN, CASHIER } from './harness.mjs'

const db = await setup()
const sell = (extra) => as(db, CASHIER, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({ id: crypto.randomUUID(), ...extra })]).then((r) => r.rows[0].s)
const E = (await db.query(`select public.current_event_id() as id`)).rows[0].id
const P = (await db.query(`select id, price::int from public.products where event_id = $1 and stock_qty > 10 and price > 100 order by name limit 1`, [E])).rows[0]
const items = [{ product_id: P.id, qty: 1 }]

console.log('QR sale')
const q = await expectOk('sale saved', () => sell({ payment_method: 'qr', card_ref: 'TX-99', cash_received: 5, card_amount: 7, items }))
check('whole amount is QR: no cash, card or change', q.payment_method === 'qr' && q.qr_amount === P.price && q.cash_amount === 0 && q.card_amount === 0 && q.cash_received === null && q.change_due === 0 && q.card_ref === 'TX-99', JSON.stringify(q))
const off = await expectOk('offline QR sale syncs', () => sell({ payment_method: 'qr', offline: true, temp_no: 'T-1', items }))
await sell({ payment_method: 'cash', items })
await sell({ payment_method: 'card', items })
await sell({ payment_method: 'split', card_amount: 100, items })
await expectErr('unknown methods still refused', /INVALID_INPUT/, () => sell({ payment_method: 'crypto', items }))
check('every sale: cash + card + QR = total', (await db.query(`select bool_and(cash_amount + card_amount + qr_amount = total) ok from public.sales`)).rows[0].ok)

console.log('cash hand-in')
const board = (await as(db, ADMIN, `select public.handover_board() as b`)).rows[0].b
check('QR invoices never wait for cash', !JSON.stringify(board).includes(q.id) && !JSON.stringify(board).includes(off.id))
await expectErr('QR invoice cannot be adjusted at the desk', /NOT_CASH/, () => as(db, ADMIN, `select public.adjust_sale_discounts($1, '[]'::jsonb)`, [q.id]))

console.log('reports')
const day = async () => (await as(db, ADMIN, `select * from public.daily_summary((now() at time zone 'UTC')::date, (now() at time zone 'UTC')::date, 'UTC')`)).rows[0]
const d = await day()
check('daily: QR on its own, parts add up', Number(d.qr) === 2 * P.price && Number(d.cash) + Number(d.card) + Number(d.qr) === Number(d.total), JSON.stringify(d))
const c = (await as(db, CASHIER, `select * from public.cashier_summary((now() at time zone 'UTC')::date, 'UTC')`)).rows[0]
check('cashier: QR shown, not owed as cash', Number(c.qr) === 2 * P.price && Number(c.outstanding) === Number(c.cash) && Number(c.cash) === 2 * P.price - 100, JSON.stringify(c))
await as(db, ADMIN, `select public.void_sale($1, 'test')`, [off.id])
check('voided QR sale leaves the total', Number((await day()).qr) === P.price)
await expectErr('logged-out users cannot call the reports', /permission denied/, () => as(db, null, `select * from public.daily_summary(current_date, current_date, 'UTC')`))

console.log('re-run and close')
await expectOk('migration runs again', () => db.exec(fs.readFileSync(path.join(REPO, 'migrations', '020_qr_payment.sql'), 'utf8')))
await as(db, ADMIN, `select public.settle_event_stock($1)`, [E])
const closed = (await as(db, ADMIN, `select * from public.close_event($1)`, [E])).rows[0]
check('closing summary has QR', Number(closed.close_summary.qr) === P.price)
summary()
