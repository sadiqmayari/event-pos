import { setup, as, expectErr, check, summary, ADMIN, CASHIER, CASHIER2 } from './harness.mjs'

const db = await setup()
const one = async (uid, sql, p) => (await as(db, uid, sql, p)).rows
const prod = async (sku) => (await db.query(`select * from public.products where sku = $1`, [sku])).rows[0]
const sell = (who, extra) => as(db, who, `select public.create_sale($1::jsonb) as s`, [JSON.stringify({ id: crypto.randomUUID(), ...extra })]).then((r) => r.rows[0].s)
const adjust = (who, id, lines, bill = null) => one(who, `select public.adjust_sale_discounts($1, $2::jsonb, $3::jsonb) as s`, [id, JSON.stringify(lines), bill && JSON.stringify(bill)]).then((r) => r[0].s)
const DESK = CASHIER2
const PR = (await db.query(`select id from public.discount_reasons where name = 'PR'`)).rows[0].id
await one(ADMIN, `update public.profiles set can_collect = true, can_discount = false where id = $1`, [DESK])

const mug = await prod('HOM-003')     // 550
const wallet = await prod('ACC-001')  // 1800
const s = await sell(CASHIER, { payment_method: 'cash', cash_received: 3000, items: [{ product_id: wallet.id, qty: 1 }, { product_id: mug.id, qty: 2 }] })
const items = (await db.query(`select id, product_id from public.sale_items where sale_id = $1 order by id`, [s.id])).rows
const w = items.find((i) => i.product_id === wallet.id).id
const m = items.find((i) => i.product_id === mug.id).id

console.log('desk custom discounts')
await expectErr('desk (not admin) cannot use the PR reason', /REASON_ADMIN_ONLY/, () => adjust(DESK, s.id, [{ sale_item_id: w, reason_id: PR, value: 10, note: 'x' }]))
await expectErr('desk cannot use a reason for the bill either', /REASON_ADMIN_ONLY/, () => adjust(DESK, s.id, [], { reason_id: PR, value: 10, note: 'x' }))
await expectErr('percent over 100 refused', /more than 100/, () => adjust(DESK, s.id, [{ sale_item_id: w, custom: true, type: 'percent', value: 120 }]))
await expectErr('zero refused', /enter the discount/, () => adjust(DESK, s.id, [{ sale_item_id: w, custom: true, type: 'amount', value: 0 }]))
await expectErr('bad type refused', /choose Rs or %/, () => adjust(DESK, s.id, [{ sale_item_id: w, custom: true, type: 'free', value: 5 }]))
await expectErr('amount above the line refused', /more than the amount/, () => adjust(DESK, s.id, [{ sale_item_id: w, custom: true, type: 'amount', value: 2000 }]))

const a = await adjust(DESK, s.id, [{ sale_item_id: w, custom: true, type: 'amount', value: 300 }])
const wl = a.items.find((i) => i.id === w)
check('Rs 300 off the wallet without a note: 2900 → 2600', a.total === 2600 && wl.discount_amount === 300 && wl.discount_reason_name === 'Desk discount' && wl.discount_note === null && wl.discount_reason_id === null, JSON.stringify({ t: a.total, wl }))
check('change recomputed', a.change_due === 400 && a.cash_amount === 2600)

const b = await adjust(DESK, s.id, [{ sale_item_id: m, custom: true, type: 'percent', value: 10, note: 'regular customer' }], { custom: true, type: 'percent', value: 5 })
const ml = b.items.find((i) => i.id === m)
check('10% on mugs (1100 → 990) and 5% bill: 1500+990=2490 → 2365', ml.discount_amount === 110 && b.bill_discount_amount === 125 && b.total === 2365 && b.bill_discount_reason_name === 'Desk discount' && ml.discount_note === 'regular customer', JSON.stringify({ t: b.total, bill: b.bill_discount_amount }))

const c = await adjust(DESK, s.id, [{ sale_item_id: w, clear: true }, { sale_item_id: m, clear: true }], { clear: true })
check('desk can remove discounts again', c.total === 2900 && c.bill_discount_amount === 0 && c.line_discount_total === 0, JSON.stringify({ t: c.total }))

const d = await adjust(ADMIN, s.id, [{ sale_item_id: w, reason_id: PR, value: 10, note: 'blogger' }])
check('an admin at the desk can still use PR', d.items.find((i) => i.id === w).discount_reason_name === 'PR' && d.total === 2720, JSON.stringify({ t: d.total }))

const rep = (await one(ADMIN, `select count(*)::int as n from public.audit_log where action = 'sale.adjust' and entity_id = $1`, [s.id]))[0].n
check('every change is in the audit log', rep === 4, String(rep))
await expectErr('nobody can call desk_discount directly', /permission denied/i, () => as(db, DESK, `select public.desk_discount('{"custom":true,"type":"amount","value":5}'::jsonb, 'line')`))

summary()
