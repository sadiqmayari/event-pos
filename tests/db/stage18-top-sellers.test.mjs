import { setup, as, check, summary, CASHIER } from './harness.mjs'

const db = await setup()
const sell = (productId, qty = 1) => as(db, CASHIER, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({
  id: crypto.randomUUID(), payment_method: 'cash', items: [{ product_id: productId, qty }],
})]).then((r) => r.rows[0].s)

const E = (await db.query(`select public.current_event_id() as id`)).rows[0].id
const [A, B, C] = (await db.query(`select id from public.products where event_id = $1 and stock_qty > 10 order by name limit 3`, [E])).rows

console.log('top sellers')
check('no sales yet: empty list', (await as(db, CASHIER, `select * from public.top_sellers($1)`, [E])).rows.length === 0)
await sell(A.id, 2); await sell(B.id, 5); await sell(A.id, 1); await sell(C.id, 1)
const v = await sell(C.id, 9)
await db.query(`update public.sales set status = 'voided' where id = $1`, [v.sale_id ?? v.id])
const rows = (await as(db, CASHIER, `select * from public.top_sellers($1, 2)`, [E])).rows
check('cashier sees event-wide best sellers, highest first, voids ignored, limited',
  rows.length === 2 && rows[0].product_id === B.id && Number(rows[0].qty) === 5 && rows[1].product_id === A.id && Number(rows[1].qty) === 3)
let anonRefused = false
try { await db.query(`set role anon; select * from public.top_sellers('${E}')`) } catch { anonRefused = true } finally { await db.query('reset role') }
check('not callable without logging in', anonRefused)

summary()
