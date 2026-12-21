import { setup, as, expectErr, check, summary, ADMIN, CASHIER } from './harness.mjs'

const db = await setup()
const one = async (uid, sql, p) => (await as(db, uid, sql, p)).rows
const prod = async (sku) => (await db.query(`select * from public.products where sku = $1`, [sku])).rows[0]
const sell = (who, extra) => as(db, who, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({
  id: crypto.randomUUID(), payment_method: 'cash', ...extra,
})]).then((r) => r.rows[0].s)

const A = await prod('ACC-001') // Leather Wallet 1800, stock 30
const B = await prod('HOM-003') // Ceramic Mug 550, stock 70
const C = await prod('APP-006') // Woolen Scarf 1250, stock 35
// list per bundle: 1800 + 2x550 + 1250 = 4150 → bundle price 3500 (saving 650)

console.log('bundles: admin setup')
const bundle = (await one(ADMIN, `insert into public.bundles (name, sku, price) values ('Gift Set', 'BND-1', 3500) returning *`))[0]
await one(ADMIN, `insert into public.bundle_items (bundle_id, product_id, qty) values ($1, $2, 1), ($1, $3, 2), ($1, $4, 1)`, [bundle.id, A.id, B.id, C.id])
check('bundle created in the open event', Boolean(bundle.event_id))
await expectErr('cashier cannot create bundles', /row-level security|permission/, () => as(db, CASHIER, `insert into public.bundles (name, price) values ('x', 1)`))
check('cashier can see bundles + items', (await one(CASHIER, `select * from public.bundle_items where bundle_id = $1`, [bundle.id])).length === 3)

console.log('selling a bundle')
const s = await sell(CASHIER, { cash_received: 10000, items: [{ bundle_id: bundle.id, qty: 2, unit_price: 3500 }, { product_id: B.id, qty: 1 }] })
const comp = s.items.filter((i) => i.bundle_id === bundle.id)
check('bundle expanded into 3 products, qty x2', comp.length === 3 && comp.find((i) => i.product_id === B.id).qty === 4)
check('bundle components total exactly 2 x 3500', comp.reduce((t, i) => t + i.line_total, 0) === 7000)
check('saving recorded as Bundle discount = 1300', comp.reduce((t, i) => t + i.discount_amount, 0) === 1300 && comp.every((i) => i.discount_reason_name === 'Bundle'))
check('sale total = 7000 + loose mug 550', s.total === 7550 && s.items_count === 9, JSON.stringify({ total: s.total, items: s.items_count }))
check('one bundle line id groups the components', new Set(comp.map((i) => i.bundle_line_id)).size === 1 && comp[0].bundle_qty === 2 && comp[0].bundle_price === 3500)
check('stock off each component (mug 70-4-1 = 65, wallet 28, scarf 33)',
  (await prod('HOM-003')).stock_qty === 65 && (await prod('ACC-001')).stock_qty === 28 && (await prod('APP-006')).stock_qty === 33)
const disc = await one(ADMIN, `select * from public.discount_report(current_date, current_date, 'UTC')`)
check('bundle savings are not listed as discounts given', disc.length === 0)

console.log('rules')
await expectErr('bundle price change detected', /PRICE_CHANGED/, () => sell(CASHIER, { items: [{ bundle_id: bundle.id, qty: 1, unit_price: 3000 }] }))
await as(db, ADMIN, `select public.adjust_stock($1, 'test', null, 1)`, [A.id])
await expectErr('not enough stock for 2 bundles (wallet 1 left)', /INSUFFICIENT_STOCK/, () => sell(CASHIER, { items: [{ bundle_id: bundle.id, qty: 2, unit_price: 3500 }] }))
await one(ADMIN, `update public.bundles set price = 9999 where id = $1`, [bundle.id])
await expectErr('bundle dearer than its items refused', /BUNDLE_PRICE_TOO_HIGH/, () => sell(CASHIER, { items: [{ bundle_id: bundle.id, qty: 1, unit_price: 9999 }] }))
await one(ADMIN, `update public.bundles set price = 3500, active = false where id = $1`, [bundle.id])
await expectErr('inactive bundle refused', /BUNDLE_INACTIVE/, () => sell(CASHIER, { items: [{ bundle_id: bundle.id, qty: 1, unit_price: 3500 }] }))

console.log('void + new event')
await one(ADMIN, `select public.void_sale($1, 'returned')`, [s.id])
check('void restores bundle component stock (mug back to 70)', (await prod('HOM-003')).stock_qty === 70)
const E1 = bundle.event_id
await one(ADMIN, `select public.settle_event_stock($1)`, [E1])
await one(ADMIN, `select public.close_event($1)`, [E1])
const E2 = (await one(ADMIN, `select (public.open_event('Next', current_date, 2, 0, $1)).id as id`, [E1]))[0].id
const nb = (await db.query(`select b.*, (select count(*)::int from public.bundle_items bi join public.products p on p.id = bi.product_id where bi.bundle_id = b.id and p.event_id = $1) as items from public.bundles b where b.event_id = $1`, [E2])).rows
check('bundles copied with the catalog, pointing at the new event\'s products', nb.length === 1 && nb[0].items === 3)
summary()
