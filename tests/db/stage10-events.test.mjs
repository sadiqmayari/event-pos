import { setup, as, expectErr, check, summary, ADMIN, CASHIER } from './harness.mjs'

const db = await setup()
const one = async (uid, sql, p) => (await as(db, uid, sql, p)).rows
const sell = (who, productId, extra = {}) => as(db, who, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({
  id: crypto.randomUUID(), payment_method: 'cash', items: [{ product_id: productId, qty: 1 }], ...extra,
})]).then((r) => r.rows[0].s)

console.log('events: migration')
const ev1 = (await db.query(`select * from public.events`)).rows
check('existing data moved into one open event', ev1.length === 1 && ev1[0].status === 'open')
const E1 = ev1[0].id
check('all seeded products belong to it', (await db.query(`select count(*)::int n from public.products where event_id <> $1`, [E1])).rows[0].n === 0)
const mug1 = (await db.query(`select id, price from public.products where sku = 'HOM-003'`)).rows[0]

const s1 = await sell(CASHIER, mug1.id)
const s2 = await sell(CASHIER, mug1.id)
check('sales stamped with the event, invoices #1, #2', s1.event_id === E1 && s1.invoice_no === 1 && s2.invoice_no === 2 && s1.event_name === 'Event Sale')

console.log('only one open event')
await expectErr('cannot open a second event while one is open', /EVENT_OPEN/, () =>
  as(db, ADMIN, `select public.open_event('Second', current_date, 3, 0, null)`))
await expectErr('cashier cannot close an event', /NOT_AUTHORIZED/, () => as(db, CASHIER, `select public.close_event($1)`, [E1]))

console.log('closing')
const checks = (await one(ADMIN, `select public.close_event_checks($1) as c`, [E1]))[0].c
check('checks list cashier cash still to collect', checks.cash_outstanding.length === 1 && Number(checks.cash_outstanding[0].outstanding) === 1100, JSON.stringify(checks))
await expectErr('cannot close while stock is left', /STOCK_NOT_SETTLED/, () => as(db, ADMIN, `select public.close_event($1)`, [E1]))
await one(ADMIN, `select public.settle_event_stock($1, $2::jsonb)`, [E1, JSON.stringify([{ product_id: mug1.id, trial: 2, missing: 1 }])])
const closed = (await one(ADMIN, `select * from public.close_event($1)`, [E1]))[0]
check('close summary records the closing stock', closed.close_summary.closing_stock.trial === 2 && closed.close_summary.closing_stock.missing === 1, JSON.stringify(closed.close_summary.closing_stock))
check('event closed with a summary', closed.status === 'closed' && Number(closed.close_summary.total) === 1100 && closed.close_summary.invoices === 2)
await expectErr('no sales once closed', /NO_OPEN_EVENT/, () => sell(CASHIER, mug1.id))
await expectErr('no stock changes in a closed event', /EVENT_CLOSED/, () => as(db, ADMIN, `select public.adjust_stock($1, 'x', 5)`, [mug1.id]))
await expectErr('no voids in a closed event', /EVENT_CLOSED/, () => as(db, ADMIN, `select public.void_sale($1, 'x')`, [s1.id]))
const upd = await one(ADMIN, `update public.products set price = 1 where id = $1 returning id`, [mug1.id])
check('closed event products cannot be edited', upd.length === 0)
check('cashier no longer sees closed event products', (await one(CASHIER, `select id from public.products`)).length === 0)

console.log('offline sale made before closing, synced after the stock count')
await expectErr('is refused: the counted stock is already 0 (sync all tills before counting)', /INSUFFICIENT_STOCK/, () =>
  sell(CASHIER, mug1.id, { offline: true, event_id: E1, client_created_at: new Date(Date.now() - 3600_000).toISOString(), unit_price: 550 }))
await expectErr('but one made after closing is refused', /EVENT_CLOSED/, () =>
  sell(CASHIER, mug1.id, { offline: true, event_id: E1, client_created_at: new Date(Date.now() + 60_000).toISOString(), unit_price: 550 }))

console.log('new event: fully separate')
const E2row = (await one(ADMIN, `select * from public.open_event('Spring Fair', current_date, 3, 5000, $1)`, [E1]))[0]
const E2 = E2row.id
const n2 = (await db.query(`select count(*)::int n, sum(stock_qty)::int s from public.products where event_id = $1`, [E2])).rows[0]
const n1 = (await db.query(`select count(*)::int n from public.products where event_id = $1`, [E1])).rows[0]
check('catalog copied, stock starts at 0', n2.n === n1.n && n2.s === 0, JSON.stringify(n2))
const mug2 = (await db.query(`select id from public.products where event_id = $1 and sku = 'HOM-003'`, [E2])).rows[0]
check('same SKU allowed in both events', Boolean(mug2))
await expectErr('new event has no stock yet', /INSUFFICIENT_STOCK/, () => sell(CASHIER, mug2.id))
await as(db, ADMIN, `select public.adjust_stock($1, 'Delivery', 10)`, [mug2.id])
const t1 = await sell(CASHIER, mug2.id)
check('invoices restart at #1 in the new event', t1.event_id === E2 && t1.invoice_no === 1)
await expectErr('cannot sell an old event\'s product in the new event', /PRODUCT_NOT_FOUND/, () => sell(CASHIER, mug1.id))
check('old event stock untouched by new event (0 after the count)', (await db.query(`select stock_qty from public.products where id = $1`, [mug1.id])).rows[0].stock_qty === 0)

const today = (await db.query(`select current_date::text d`)).rows[0].d
const d1 = (await one(ADMIN, `select * from public.daily_summary($1::date, $1::date, 'UTC', $2)`, [today, E1]))[0]
const d2 = (await one(ADMIN, `select * from public.daily_summary($1::date, $1::date, 'UTC')`, [today]))[0]
check('reports are per event (old 2 invoices, new 1)', d1.invoices === 2 && d2.invoices === 1, JSON.stringify([d1, d2]))
const exp = (await one(ADMIN, `select public.expected_cash($1::date, 'UTC') as e`, [today]))[0].e
check('opening float comes from the event', Number(exp.opening_float) === 5000)
await expectErr('only the open event can be edited', /EVENT_CLOSED/, () =>
  as(db, ADMIN, `select public.update_event($1, 'Renamed', current_date, 4, 0)`, [E1]))
check('cashier sees only the open event products', (await one(CASHIER, `select distinct event_id from public.products`)).every((r) => r.event_id === E2))
summary()
