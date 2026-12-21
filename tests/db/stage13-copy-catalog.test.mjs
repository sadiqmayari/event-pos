import { setup, as, expectErr, check, summary, ADMIN, CASHIER } from './harness.mjs'

const db = await setup()
const one = async (uid, sql, p) => (await as(db, uid, sql, p)).rows
const prod = async (sku) => (await db.query(`select * from public.products where sku = $1`, [sku])).rows[0]

const E1 = (await db.query(`select public.current_event_id() as id`)).rows[0].id
const A = await prod('ACC-001'); const B = await prod('HOM-003')
const bundle = (await one(ADMIN, `insert into public.bundles (name, sku, price) values ('Pair', 'BND-P', 2000) returning *`))[0]
await one(ADMIN, `insert into public.bundle_items (bundle_id, product_id, qty) values ($1, $2, 1), ($1, $3, 1)`, [bundle.id, A.id, B.id])
const n1 = (await db.query(`select count(*)::int n from public.products where event_id = $1`, [E1])).rows[0].n

console.log('copy products from a past event into the open one')
await one(ADMIN, `select public.settle_event_stock($1)`, [E1])
await one(ADMIN, `select public.close_event($1)`, [E1])
await expectErr('no open event: nothing to copy into', /NO_OPEN_EVENT|EVENT/, () => as(db, ADMIN, `select public.copy_catalog_from($1)`, [E1]))
const E2 = (await one(ADMIN, `select (public.open_event('Fresh', current_date, 2, 0, null)).id as id`))[0].id
check('new event started empty', (await db.query(`select count(*)::int n from public.products where event_id = $1`, [E2])).rows[0].n === 0)
await expectErr('cashier cannot copy', /NOT_AUTHORIZED/, () => as(db, CASHIER, `select public.copy_catalog_from($1)`, [E1]))
await expectErr('cannot copy from the open event itself', /INVALID_INPUT/, () => as(db, ADMIN, `select public.copy_catalog_from($1)`, [E2]))

// one product already added by hand: it must be skipped, not duplicated
await one(ADMIN, `insert into public.products (name, sku, category, price) values ('Wallet (new price)', 'ACC-001', 'Acc', 2000)`)
const r1 = (await one(ADMIN, `select public.copy_catalog_from($1) as r`, [E1]))[0].r
check('all other products copied, existing one skipped', r1.products === n1 - 1 && r1.skipped === 1, JSON.stringify(r1))
const p2 = (await db.query(`select count(*)::int n, sum(stock_qty)::int s from public.products where event_id = $1`, [E2])).rows[0]
check('stock starts at 0, no duplicates', p2.n === n1 && p2.s === 0, JSON.stringify(p2))
check('hand-added product kept its own price', (await db.query(`select price from public.products where event_id = $1 and sku = 'ACC-001'`, [E2])).rows[0].price == 2000)
check('bundle copied', r1.bundles === 1)
const items = (await db.query(`select count(*)::int n from public.bundle_items bi join public.bundles b on b.id = bi.bundle_id join public.products p on p.id = bi.product_id where b.event_id = $1 and p.event_id = $1`, [E2])).rows[0].n
check('bundle points at the open event\'s products', items === 2)

const r2 = (await one(ADMIN, `select public.copy_catalog_from($1) as r`, [E1]))[0].r
check('pressing again adds nothing', r2.products === 0 && r2.bundles === 0 && r2.skipped === n1, JSON.stringify(r2))
summary()
