import fs from 'node:fs'
import path from 'node:path'
import { REPO, setup, as, expectErr, expectOk, check, summary, ADMIN, CASHIER } from './harness.mjs'

const db = await setup()
const sell = (extra) => as(db, CASHIER, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({ id: crypto.randomUUID(), ...extra })]).then((r) => r.rows[0].s)
const E = (await db.query(`select public.current_event_id() as id`)).rows[0].id
const P = (await db.query(`select id, price::int from public.products where event_id = $1 and stock_qty > 10 and price > 150 order by name limit 1`, [E])).rows[0]
const items = [{ product_id: P.id, qty: 1 }]
const cashPart = P.price - 100

console.log('QR + Cash sale')
const q = await expectOk('sale saved', () => sell({ payment_method: 'qr_cash', qr_amount: 100, card_amount: 7, cash_received: cashPart + 50, card_ref: 'TX-1', items }))
check('QR part, cash part and change are right; no card', q.payment_method === 'qr_cash' && q.qr_amount === 100 && q.cash_amount === cashPart && q.card_amount === 0 && q.change_due === 50 && q.card_ref === 'TX-1', JSON.stringify(q))
const off = await expectOk('offline sale syncs, exact cash assumed', () => sell({ payment_method: 'qr_cash', qr_amount: 100, offline: true, temp_no: 'T-1', items }))
check('exact cash, no change', off.cash_received === cashPart && off.change_due === 0)
await expectErr('QR part is required', /INSUFFICIENT_PAYMENT/, () => sell({ payment_method: 'qr_cash', items }))
await expectErr('QR part must be less than the total', /INSUFFICIENT_PAYMENT/, () => sell({ payment_method: 'qr_cash', qr_amount: P.price, items }))
await expectErr('cash must cover the rest', /INSUFFICIENT_PAYMENT/, () => sell({ payment_method: 'qr_cash', qr_amount: 100, cash_received: cashPart - 1, items }))

console.log('the other methods ignore a stray QR amount')
const others = []
for (const m of ['cash', 'card', 'qr', 'split']) others.push(await sell({ payment_method: m, qr_amount: 33, card_amount: 40, items }))
check('cash, card, QR and cash + card unchanged', others.map((s) => [s.cash_amount, s.card_amount, s.qr_amount].join()).join(' ') === `${P.price},0,0 0,${P.price},0 0,0,${P.price} ${P.price - 40},40,0`)
check('every sale: cash + card + QR = total', (await db.query(`select bool_and(cash_amount + card_amount + qr_amount = total) ok from public.sales`)).rows[0].ok)

console.log('collect-cash desk')
const board = (await as(db, ADMIN, `select public.handover_board() as b`)).rows[0].b
check('only the cash part waits to be handed in', JSON.stringify(board).includes(q.id) && JSON.stringify(board).includes(`"cash_amount": ${cashPart}`) || JSON.stringify(board).includes(`"cash_amount":${cashPart}`))
const bill = (v) => JSON.stringify({ custom: true, type: 'amount', value: v })
const adj = (await as(db, ADMIN, `select public.adjust_sale_discounts($1, '[]'::jsonb, $2::jsonb) as s`, [q.id, bill(10)])).rows[0].s
check('discount comes off the cash part, QR stays', adj.total === P.price - 10 && adj.qr_amount === 100 && adj.cash_amount === cashPart - 10 && adj.change_due === 60, JSON.stringify(adj))
await expectErr('discount cannot eat into the QR part', /BELOW_CARD_PART.*QR/, () => as(db, ADMIN, `select public.adjust_sale_discounts($1, '[]'::jsonb, $2::jsonb)`, [q.id, bill(cashPart)]))
const split = others[3]
const adj2 = (await as(db, ADMIN, `select public.adjust_sale_discounts($1, '[]'::jsonb, $2::jsonb) as s`, [split.id, bill(10)])).rows[0].s
check('cash + card adjusts as before', adj2.card_amount === 40 && adj2.cash_amount === P.price - 50)

console.log('reports and re-run')
const d = (await as(db, ADMIN, `select * from public.daily_summary((now() at time zone 'UTC')::date, (now() at time zone 'UTC')::date, 'UTC')`)).rows[0]
check('daily: QR parts counted, all adds up', Number(d.qr) === 200 + P.price && Number(d.cash) + Number(d.card) + Number(d.qr) === Number(d.total), JSON.stringify(d))
await expectOk('migration runs again', () => db.exec(fs.readFileSync(path.join(REPO, 'migrations', '021_qr_plus_cash.sql'), 'utf8')))
await expectErr('logged-out users cannot adjust', /permission denied/, () => as(db, null, `select public.adjust_sale_discounts($1, '[]'::jsonb)`, [q.id]))
summary()
