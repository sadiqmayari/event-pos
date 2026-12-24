import fs from 'node:fs'
import path from 'node:path'
import { REPO, setup, as, expectErr, expectOk, check, summary, ADMIN, CASHIER } from './harness.mjs'

const db = await setup()
const sell = (extra, who = CASHIER) => as(db, who, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({ id: crypto.randomUUID(), ...extra })]).then((r) => r.rows[0].s)
const change = (id, m, part = null, ref = null, who = ADMIN) => as(db, who, `select public.change_sale_payment($1, $2, $3, $4) as s`, [id, m, part, ref]).then((r) => r.rows[0].s)
const receive = (id) => as(db, ADMIN, `select public.mark_cash_received(array[$1]::uuid[])`, [id])
const waiting = async (id) => (await as(db, ADMIN, `select public.handover_board() as b`)).rows[0].b.pending.some((p) => p.id === id)
const parts = (s) => [s.payment_method, s.cash_amount, s.card_amount, s.qr_amount].join()
const E = (await db.query(`select public.current_event_id() as id`)).rows[0].id
const P = (await db.query(`select id, price::int from public.products where event_id = $1 and stock_qty > 15 and price > 150 order by name limit 1`, [E])).rows[0]
const items = [{ product_id: P.id, qty: 1 }]
const T = P.price

console.log('cash by mistake, really QR')
const a = await sell({ payment_method: 'cash', cash_received: T + 500, items })
const stock = async () => (await db.query(`select stock_qty from public.products where id = $1`, [P.id])).rows[0].stock_qty
const before = await stock()
check('waits for cash first', await waiting(a.id))
await expectErr('cashier cannot change it', /NOT_AUTHORIZED/, () => change(a.id, 'qr', null, null, CASHIER))
await expectErr('logged-out users cannot call it', /permission denied/, () => change(a.id, 'qr', null, null, null))
const q = await expectOk('admin changes it to QR', () => change(a.id, 'qr', null, ' TX-5 '))
check('all QR, no cash, no change, ref kept', parts(q) === `qr,0,0,${T}` && q.cash_received === null && q.change_due === 0 && q.card_ref === 'TX-5', JSON.stringify(q))
check('total and stock unchanged', q.total === T && (await stock()) === before)
check('no longer waits for cash', !(await waiting(a.id)))
await expectErr('same again is refused', /NO_CHANGE/, () => change(a.id, 'qr'))
const log = (await db.query(`select actor_id, details from public.audit_log where action = 'sale.payment_changed'`)).rows
check('audit log has who, from and to', log.length === 1 && log[0].actor_id === ADMIN && log[0].details.from.method === 'cash' && log[0].details.to.method === 'qr')

console.log('two-part payments')
for (const bad of [null, 0, -5, T]) await expectErr(`QR part ${bad} refused`, /INSUFFICIENT_PAYMENT/, () => change(a.id, 'qr_cash', bad))
check('QR + cash', parts(await change(a.id, 'qr_cash', 100)) === `qr_cash,${T - 100},0,100` && await waiting(a.id))
check('QR part can be corrected', parts(await change(a.id, 'qr_cash', 120)) === `qr_cash,${T - 120},0,120`)
check('cash + card', parts(await change(a.id, 'split', 40)) === `split,${T - 40},40,0`)
check('card', parts(await change(a.id, 'card')) === `card,0,${T},0`)
const c = await change(a.id, 'cash', null, 'x')
check('back to cash: waits, no reference', parts(c) === `cash,${T},0,0` && c.card_ref === null && await waiting(a.id))
await expectErr('unknown method refused', /INVALID_INPUT/, () => change(a.id, 'crypto'))

console.log('cash already handed in')
await receive(a.id)
const less = await change(a.id, 'qr_cash', 100)
check('less cash: stays received', less.cash_received_at !== null && !(await waiting(a.id)))
const more = await change(a.id, 'cash')
check('more cash: waits again', more.cash_received_at === null && await waiting(a.id))
await receive(a.id)
const none = await change(a.id, 'qr')
check('no cash: not in the received list', none.cash_received_at === null)

console.log('admin sales, voided and closed')
const own = await sell({ payment_method: 'qr', items }, ADMIN)
check('admin sale to cash counts as collected', (await change(own.id, 'cash')).cash_received_at !== null && !(await waiting(own.id)))
await as(db, ADMIN, `select public.void_sale($1, 'test')`, [own.id])
await expectErr('voided invoice refused', /ALREADY_VOIDED/, () => change(own.id, 'qr'))
check('cash + card + QR = total everywhere', (await db.query(`select bool_and(cash_amount + card_amount + qr_amount = total) ok from public.sales`)).rows[0].ok)
await expectOk('migration runs again', () => db.exec(fs.readFileSync(path.join(REPO, 'migrations', '022_change_payment.sql'), 'utf8')))
await as(db, ADMIN, `select public.settle_event_stock($1)`, [E])
await as(db, ADMIN, `select * from public.close_event($1)`, [E])
await expectErr('closed event refused', /EVENT_CLOSED/, () => change(a.id, 'cash'))
summary()
