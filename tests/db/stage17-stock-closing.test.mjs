import { setup, as, expectErr, check, summary, ADMIN, CASHIER } from './harness.mjs'

const db = await setup()
const one = async (uid, sql, p) => (await as(db, uid, sql, p)).rows
const sell = (productId, qty = 1) => as(db, CASHIER, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({
  id: crypto.randomUUID(), payment_method: 'cash', items: [{ product_id: productId, qty }],
})]).then((r) => r.rows[0].s)
const stock = async (id) => (await db.query(`select stock_qty from public.products where id = $1`, [id])).rows[0].stock_qty

const E = (await db.query(`select public.current_event_id() as id`)).rows[0].id
const prods = (await db.query(`select id, name, stock_qty from public.products where event_id = $1 and stock_qty > 5 order by name limit 2`, [E])).rows
const [A, B] = prods
await sell(A.id, 3)
const aLeft = A.stock_qty - 3
const totalBefore = (await db.query(`select sum(stock_qty)::int n from public.products where event_id = $1`, [E])).rows[0].n

console.log('closing stock count: refused cases change nothing')
await expectErr('cashier cannot do the count', /NOT_AUTHORIZED/, () => as(db, CASHIER, `select public.settle_event_stock($1)`, [E]))
await expectErr('entries over what is left are refused', /INVALID_INPUT.*more than/, () =>
  as(db, ADMIN, `select public.settle_event_stock($1, $2::jsonb)`, [E, JSON.stringify([{ product_id: A.id, trial: aLeft, missing: 1 }])]))
await expectErr('negative numbers are refused', /INVALID_INPUT/, () =>
  as(db, ADMIN, `select public.settle_event_stock($1, $2::jsonb)`, [E, JSON.stringify([{ product_id: A.id, damaged: -1 }])]))
await expectErr('fractions are refused', /whole number/, () =>
  as(db, ADMIN, `select public.settle_event_stock($1, $2::jsonb)`, [E, JSON.stringify([{ product_id: A.id, gift: 1.5 }])]))
await expectErr('unknown products are refused', /PRODUCT_NOT_FOUND/, () =>
  as(db, ADMIN, `select public.settle_event_stock($1, $2::jsonb)`, [E, JSON.stringify([{ product_id: crypto.randomUUID(), trial: 1 }])]))
check('nothing changed after refused counts (all-or-nothing)',
  (await db.query(`select sum(stock_qty)::int n from public.products where event_id = $1`, [E])).rows[0].n === totalBefore
  && (await db.query(`select count(*)::int n from public.stock_movements where type = 'closing'`)).rows[0].n === 0)
await expectErr('event cannot close before the count', /STOCK_NOT_SETTLED/, () => as(db, ADMIN, `select public.close_event($1)`, [E]))
const pre = (await one(ADMIN, `select public.close_event_checks($1) as c`, [E]))[0].c
check('close checks show the units still to count', pre.stock_units_left === totalBefore, JSON.stringify(pre))

console.log('the count')
const tot = (await one(ADMIN, `select public.settle_event_stock($1, $2::jsonb) as t`, [E, JSON.stringify([
  { product_id: A.id, trial: 2, damaged: 1, gift: 1, missing: 1 },
  { product_id: B.id, trial: '3' },
])]))[0].t
check('every product is now 0', (await db.query(`select count(*)::int n from public.products where event_id = $1 and stock_qty <> 0`, [E])).rows[0].n === 0)
check('totals: trials 5, damaged 1, gifts 1, missing 1, rest returned',
  tot.trial === 5 && tot.damaged === 1 && tot.gift === 1 && tot.missing === 1 && tot.returned === totalBefore - 8, JSON.stringify(tot))
const ledgerA = (await db.query(`select closing_category c, delta, qty_after from public.stock_movements where product_id = $1 and type = 'closing' order by id`, [A.id])).rows
check('ledger rows for A: trial, damaged, gift, missing, returned ending at 0',
  ledgerA.map((r) => r.c).join() === 'trial,damaged,gift,missing,returned' && ledgerA.at(-1).qty_after === 0 && ledgerA.at(-1).delta === -(aLeft - 5), JSON.stringify(ledgerA))
check('product not listed is returned in full',
  (await db.query(`select count(*)::int n from public.stock_movements m join public.products p on p.id = m.product_id where p.event_id = $1 and m.type = 'closing' and m.closing_category <> 'returned' and p.id not in ($2, $3)`, [E, A.id, B.id])).rows[0].n === 0)
const again = (await one(ADMIN, `select public.settle_event_stock($1) as t`, [E]))[0].t
check('running it again changes nothing', again.products === 0 && await stock(A.id) === 0)

console.log('report')
const rep = await one(ADMIN, `select * from public.closing_stock_report($1)`, [E])
const rA = rep.find((r) => r.product_id === A.id)
check('A: received − sold − trials − damaged − gifts − missing − returned = 0',
  rA.received === A.stock_qty && rA.sold === 3 && rA.trial === 2 && rA.damaged === 1 && rA.gift === 1 && rA.missing === 1 && rA.returned === aLeft - 5 && rA.left_now === 0, JSON.stringify(rA))
check('every row balances', rep.every((r) => r.received - r.sold - r.trial - r.damaged - r.gift - r.missing - r.returned === r.left_now))
await expectErr('cashier cannot read the report', /NOT_AUTHORIZED/, () => as(db, CASHIER, `select * from public.closing_stock_report($1)`, [E]))

console.log('closing')
const closed = (await one(ADMIN, `select * from public.close_event($1)`, [E]))[0]
check('event closes once stock is 0, summary keeps the count', closed.status === 'closed' && closed.close_summary.closing_stock.trial === 5)
await expectErr('no count on a closed event', /EVENT_CLOSED/, () => as(db, ADMIN, `select public.settle_event_stock($1)`, [E]))
check('report still works after closing', (await one(ADMIN, `select * from public.closing_stock_report($1)`, [E])).length === rep.length)
summary()
