import fs from 'node:fs'
import path from 'node:path'
import { REPO, setup, as, expectErr, expectOk, check, summary, ADMIN, CASHIER } from './harness.mjs'

const db = await setup()
const sell = (items, extra = {}) => as(db, CASHIER, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({
  id: crypto.randomUUID(), payment_method: 'cash', items, ...extra,
})]).then((r) => r.rows[0].s)
const stock = async (id) => (await db.query(`select stock_qty from public.products where id = $1`, [id])).rows[0].stock_qty
const allow = (uid, on, id = A.id) => as(db, uid, `update public.products set allow_oversell = $1 where id = $2 returning id`, [on, id])

const E = (await db.query(`select public.current_event_id() as id`)).rows[0].id
const [A, B] = (await db.query(`select id, name, sku, price, stock_qty from public.products where event_id = $1 and stock_qty > 5 and sku is not null order by name limit 2`, [E])).rows

console.log('switch off (default)')
await expectErr('short sale refused', /INSUFFICIENT_STOCK/, () => sell([{ product_id: A.id, qty: A.stock_qty + 1 }]))
check('cashier cannot turn it on', (await allow(CASHIER, true)).rows.length === 0)

console.log('switch on')
check('admin can turn it on', (await allow(ADMIN, true)).rows.length === 1)
const s = await expectOk('sale beyond stock accepted', () => sell([{ product_id: A.id, qty: A.stock_qty + 3 }]))
check('stock is -3', await stock(A.id) === -3)
await expectErr('a product that is not ticked is still refused', /INSUFFICIENT_STOCK/, () => sell([{ product_id: B.id, qty: B.stock_qty + 1 }]))
await expectErr('mixed cart: refused because of the unticked product', /INSUFFICIENT_STOCK/, () => sell([{ product_id: A.id, qty: 1 }, { product_id: B.id, qty: B.stock_qty + 1 }]))
await expectOk('selling again from below 0', () => sell([{ product_id: A.id, qty: 1 }]))
const b = (await db.query(`insert into public.bundles (event_id, name, price) values ($1, 'Pair', 1) returning id`, [E])).rows[0].id
await db.query(`insert into public.bundle_items (bundle_id, product_id, qty) values ($1, $2, 1), ($1, $3, 1)`, [b, A.id, B.id])
await expectOk('bundle with an out-of-stock item', () => sell([{ bundle_id: b, qty: 1 }]))
check('stock is -5', await stock(A.id) === -5)
await expectErr('bundle refused when its unticked item is short', /INSUFFICIENT_STOCK/, () => sell([{ bundle_id: b, qty: B.stock_qty }]))
await db.query(`update public.products set active = false where id = $1`, [B.id])
await expectErr('hidden products are still refused', /PRODUCT_INACTIVE/, () => sell([{ product_id: B.id, qty: 1 }]))
await db.query(`update public.products set active = true where id = $1`, [B.id])

console.log('correcting stock below 0')
await expectOk('small delivery is accepted', () => as(db, ADMIN, `select public.adjust_stock($1, 'Delivery', 2)`, [A.id]))
check('stock is -3', await stock(A.id) === -3)
await expectErr('removing more is refused', /NEGATIVE_STOCK/, () => as(db, ADMIN, `select public.adjust_stock($1, 'Lost', -1)`, [A.id]))
await expectOk('CSV price update without a stock value', () => as(db, ADMIN, `select public.import_products($1::jsonb, 'set')`, [JSON.stringify([{ name: A.name, sku: A.sku, price: A.price }])]))
await expectErr('CSV cannot lower it further', /negative/, () => as(db, ADMIN, `select public.import_products($1::jsonb, 'add')`, [JSON.stringify([{ name: A.name, sku: A.sku, stock_qty: -1 }])]))
await expectOk('voiding puts the units back', () => as(db, ADMIN, `select public.void_sale($1, 'test')`, [s.id]))
check('stock after void', await stock(A.id) === A.stock_qty)

console.log('re-running the migration, also over the earlier version')
const sql = fs.readFileSync(path.join(REPO, 'migrations', '019_sell_without_stock.sql'), 'utf8')
await db.exec(`alter table public.settings add column allow_oversell boolean not null default false; alter publication supabase_realtime add table public.settings`)
await expectOk('runs again', () => db.exec(sql))
check('ticks are kept', (await db.query(`select allow_oversell a from public.products where id = $1`, [A.id])).rows[0].a === true)

console.log('switch off again, then closing')
await sell([{ product_id: A.id, qty: A.stock_qty + 4 }])
await allow(ADMIN, false)
await expectErr('refused again once off', /INSUFFICIENT_STOCK/, () => sell([{ product_id: A.id, qty: 1 }]))
await allow(ADMIN, true)
const chk = (await as(db, ADMIN, `select public.close_event_checks($1) as c`, [E])).rows[0].c
check('checks list oversold units separately', chk.stock_units_oversold === 4 && chk.stock_units_left > 0, JSON.stringify(chk))
const tot = (await as(db, ADMIN, `select public.settle_event_stock($1) as t`, [E])).rows[0].t
check('count settles oversold units', tot.oversold === 4 && await stock(A.id) === 0, JSON.stringify(tot))
const rep = (await as(db, ADMIN, `select * from public.closing_stock_report($1)`, [E])).rows
check('every report row balances', rep.every((r) => r.received - r.sold - r.trial - r.damaged - r.gift - r.missing - r.returned === r.left_now && r.left_now === 0))
await expectErr('no short sale after the count, even when on', /INSUFFICIENT_STOCK/, () => sell([{ product_id: A.id, qty: 1 }]))
check('ledger matches stock', (await db.query(`select count(*)::int n from public.products p where event_id = $1 and stock_qty <> (select coalesce(sum(delta), 0) from public.stock_movements where product_id = p.id)`, [E])).rows[0].n === 0)
await expectOk('event closes', () => as(db, ADMIN, `select public.close_event($1)`, [E]))
summary()
