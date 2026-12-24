-- =====================================================================
-- Event POS — 019: option per product to sell it when out of stock
--
-- products.allow_oversell (admin, Edit product; off by default).
--   on  = this product is sold even if stock is short; its stock goes
--         below 0 and shows how many were sold without recorded stock.
--   off = the sale is refused.
-- A bundle needs every short product in it to be allowed.
-- After the closing stock count, short sales are refused either way.
-- Safe to run again (also if an earlier version of this file was run).
-- =====================================================================

alter table public.products add column if not exists allow_oversell boolean not null default false;
grant insert (allow_oversell), update (allow_oversell) on public.products to authenticated;  -- RLS: admins only

-- stock may now be negative; adjust_stock and import_products still never take it below 0
alter table public.products drop constraint if exists products_stock_qty_check;

-- an earlier version of this file had one switch for all products
do $$
begin
  if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'settings') then
    alter publication supabase_realtime drop table public.settings;
  end if;
end $$;
alter table public.settings drop column if exists allow_oversell;

-- ---------- process_sale: + allow_oversell ----------
create or replace function public.process_sale(p jsonb, p_cashier uuid, p_created_at timestamptz default now(), p_enforce_permission boolean default true)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_offline boolean := coalesce((p ->> 'offline')::boolean, false);
  v_client_at timestamptz := nullif(p ->> 'client_created_at', '')::timestamptz;
  v_event uuid; v_ev public.events; v_cashier_name text;
  v_items jsonb := '[]'::jsonb;
  v_item jsonb; v_prod public.products; v_qty int; v_price bigint; v_gross bigint; v_disc bigint; v_d jsonb;
  v_subtotal bigint := 0; v_line_disc bigint := 0;
  v_bill jsonb; v_bill_disc bigint; v_total bigint;
  v_method text := p ->> 'payment_method';
  v_cash_received bigint := nullif(p ->> 'cash_received', '')::numeric;
  v_card bigint := coalesce(nullif(p ->> 'card_amount', '')::numeric, 0);
  v_cash bigint; v_change bigint := 0; v_invoice bigint; v_items_count int := 0;
  v_short jsonb := '[]'::jsonb; v_changed jsonb := '[]'::jsonb; v_lines jsonb := '[]'::jsonb;
  v_req jsonb; v_line jsonb; r record; c record;
  -- bundles
  v_b public.bundles; v_bid uuid; v_bqty int; v_bprice bigint; v_list bigint; v_n int; v_btotal bigint;
  v_line_id uuid; v_left bigint; v_i int; v_g bigint; v_lt bigint;
  v_counted boolean;
begin
  begin
    v_id := (p ->> 'id')::uuid;
  exception when others then
    raise exception 'INVALID_INPUT: sale id must be a uuid';
  end;
  if v_id is null then raise exception 'INVALID_INPUT: sale id is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  if exists (select 1 from public.sales where id = v_id) then return public.sale_json(v_id); end if;

  begin
    v_event := nullif(p ->> 'event_id', '')::uuid;
  exception when others then
    raise exception 'INVALID_INPUT: bad event id';
  end;
  v_event := coalesce(v_event, public.current_event_id());
  if v_event is null then raise exception 'NO_OPEN_EVENT: no event is open. An admin must start an event first.'; end if;
  select * into v_ev from public.events where id = v_event for update;
  if v_ev.id is null then raise exception 'NOT_FOUND: event not found'; end if;
  if v_ev.status = 'closed' and not (v_offline and v_client_at is not null and v_client_at < v_ev.closed_at) then
    raise exception 'EVENT_CLOSED: the event "%" is closed; no more sales can be recorded in it', v_ev.name;
  end if;

  if jsonb_typeof(p -> 'items') <> 'array' or jsonb_array_length(p -> 'items') = 0 then raise exception 'EMPTY_CART: the cart is empty'; end if;
  if v_method is null or v_method not in ('cash', 'card', 'split') then raise exception 'INVALID_INPUT: payment method must be cash, card or split'; end if;
  select full_name into v_cashier_name from public.profiles where id = p_cashier;
  if v_cashier_name is null then raise exception 'NOT_AUTHORIZED: unknown cashier'; end if;

  -- ---------- expand bundles into their products ----------
  for v_item in select value from jsonb_array_elements(p -> 'items') loop
    if nullif(v_item ->> 'bundle_id', '') is null then
      v_items := v_items || jsonb_build_array(v_item);
      continue;
    end if;
    begin
      v_bid := (v_item ->> 'bundle_id')::uuid;
      v_bqty := (v_item ->> 'qty')::int;
    exception when others then
      raise exception 'INVALID_INPUT: bad bundle line';
    end;
    if v_bqty is null or v_bqty <= 0 then raise exception 'INVALID_INPUT: bundle quantity must be at least 1'; end if;
    select * into v_b from public.bundles where id = v_bid;
    if v_b.id is null or v_b.event_id <> v_event then raise exception 'BUNDLE_NOT_FOUND: a bundle in the cart is not part of this event'; end if;
    if not v_b.active and not v_offline then raise exception 'BUNDLE_INACTIVE: "%" is no longer for sale', v_b.name; end if;
    if v_offline then
      v_bprice := coalesce(nullif(v_item ->> 'unit_price', '')::numeric, v_b.price);
    else
      v_bprice := v_b.price;
      if v_item ? 'unit_price' and (v_item ->> 'unit_price')::numeric <> v_b.price then
        v_changed := v_changed || jsonb_build_object('bundle_id', v_b.id, 'name', v_b.name,
          'old_price', (v_item ->> 'unit_price')::numeric, 'new_price', v_b.price);
      end if;
    end if;

    select coalesce(sum(pr.price * bi.qty), 0), count(*) into v_list, v_n
      from public.bundle_items bi join public.products pr on pr.id = bi.product_id where bi.bundle_id = v_b.id;
    if v_n = 0 then raise exception 'INVALID_BUNDLE: "%" has no products', v_b.name; end if;
    v_list := v_list * v_bqty;
    v_btotal := v_bprice * v_bqty;
    if v_btotal > v_list then
      raise exception 'BUNDLE_PRICE_TOO_HIGH: "%" costs more than its items bought separately; fix its price', v_b.name;
    end if;

    v_line_id := gen_random_uuid(); v_left := v_btotal; v_i := 0;
    for c in select bi.product_id, bi.qty, pr.price from public.bundle_items bi join public.products pr on pr.id = bi.product_id
              where bi.bundle_id = v_b.id order by pr.price * bi.qty, bi.product_id loop
      v_i := v_i + 1;
      v_g := c.price * c.qty * v_bqty;
      if v_i = v_n then v_lt := v_left;
      else v_lt := coalesce(round(v_btotal::numeric * v_g / nullif(v_list, 0)), 0)::bigint; v_left := v_left - v_lt;
      end if;
      v_items := v_items || jsonb_build_array(jsonb_build_object(
        'product_id', c.product_id, 'qty', c.qty * v_bqty, 'unit_price', c.price,
        'bundle_id', v_b.id, 'bundle_name', v_b.name, 'bundle_line_id', v_line_id,
        'bundle_price', v_bprice, 'bundle_qty', v_bqty, 'line_total', v_lt));
    end loop;
  end loop;

  for v_item in select value from jsonb_array_elements(v_items) loop
    begin
      v_qty := (v_item ->> 'qty')::int;
      perform (v_item ->> 'product_id')::uuid;
    exception when others then
      raise exception 'INVALID_INPUT: each item needs a product id and a whole-number quantity';
    end;
    if v_qty is null or v_qty <= 0 then raise exception 'INVALID_INPUT: quantity must be at least 1'; end if;
  end loop;
  select jsonb_agg(jsonb_build_object('product_id', pid, 'qty', qty) order by pid) into v_req
    from (select (x ->> 'product_id')::uuid as pid, sum((x ->> 'qty')::int)::int as qty
            from jsonb_array_elements(v_items) x group by 1) t;

  -- products marked allow_oversell may go below 0, but never after the closing stock count
  v_counted := exists (select 1 from public.stock_movements m where m.event_id = v_event and m.type = 'closing');

  perform 1 from public.products where id in (select product_id from jsonb_to_recordset(v_req) as t(product_id uuid, qty int)) order by id for update;
  for r in select q.product_id, q.qty, pr.id as found, pr.name, pr.stock_qty, pr.active, pr.event_id, pr.allow_oversell
             from jsonb_to_recordset(v_req) as q(product_id uuid, qty int) left join public.products pr on pr.id = q.product_id loop
    if r.found is null or r.event_id <> v_event then raise exception 'PRODUCT_NOT_FOUND: a product in the cart is not part of this event'; end if;
    if not r.active and not v_offline then raise exception 'PRODUCT_INACTIVE: "%" is no longer for sale', r.name; end if;
    if r.stock_qty < r.qty and (v_counted or not r.allow_oversell) then
      v_short := v_short || jsonb_build_object('product_id', r.product_id, 'name', r.name, 'requested', r.qty, 'available', greatest(r.stock_qty, 0));
    end if;
  end loop;
  if jsonb_array_length(v_short) > 0 then
    raise exception 'INSUFFICIENT_STOCK: not enough stock for %',
      (select string_agg(x ->> 'name', ', ') from jsonb_array_elements(v_short) x) using detail = v_short::text;
  end if;

  for v_item in select value from jsonb_array_elements(v_items) loop
    select * into v_prod from public.products where id = (v_item ->> 'product_id')::uuid;
    v_qty := (v_item ->> 'qty')::int;
    if v_item ? 'bundle_line_id' then
      -- bundle component: list price, the allocated bundle saving is its discount
      v_price := (v_item ->> 'unit_price')::bigint;
      v_gross := v_price * v_qty;
      v_disc := v_gross - (v_item ->> 'line_total')::bigint;
      v_d := jsonb_build_object('type', 'amount', 'value', v_disc, 'reason_name', 'Bundle');
    else
      if v_offline then
        v_price := coalesce(nullif(v_item ->> 'unit_price', '')::numeric, v_prod.price);
      else
        v_price := v_prod.price;
        if v_item ? 'unit_price' and (v_item ->> 'unit_price')::numeric <> v_prod.price then
          v_changed := v_changed || jsonb_build_object('product_id', v_prod.id, 'name', v_prod.name,
            'old_price', (v_item ->> 'unit_price')::numeric, 'new_price', v_prod.price);
        end if;
      end if;
      if v_price < 0 then raise exception 'INVALID_INPUT: price cannot be negative'; end if;
      v_gross := v_price * v_qty;
      v_d := public.check_discount(v_item ->> 'discount_reason_id', v_item ->> 'discount_type',
               nullif(v_item ->> 'discount_value', '')::numeric, v_item ->> 'discount_note', 'line', p_cashier, p_enforce_permission);
      v_disc := case when v_d is null then 0 else public.calc_discount(v_gross, v_d ->> 'type', (v_d ->> 'value')::numeric) end;
    end if;
    v_subtotal := v_subtotal + (v_gross - v_disc);
    v_line_disc := v_line_disc + v_disc;
    v_items_count := v_items_count + v_qty;
    v_lines := v_lines || jsonb_build_object(
      'product_id', v_prod.id, 'name', v_prod.name, 'sku', v_prod.sku, 'category', v_prod.category,
      'unit_price', v_price, 'qty', v_qty, 'discount_amount', v_disc, 'line_total', v_gross - v_disc,
      'discount_type', v_d ->> 'type', 'discount_value', (v_d ->> 'value')::numeric,
      'reason_id', v_d ->> 'reason_id', 'reason_name', v_d ->> 'reason_name', 'note', v_d ->> 'note',
      'bundle_id', v_item ->> 'bundle_id', 'bundle_name', v_item ->> 'bundle_name', 'bundle_line_id', v_item ->> 'bundle_line_id',
      'bundle_price', v_item ->> 'bundle_price', 'bundle_qty', v_item ->> 'bundle_qty');
  end loop;
  if jsonb_array_length(v_changed) > 0 then
    raise exception 'PRICE_CHANGED: price changed for %',
      (select string_agg(x ->> 'name', ', ') from jsonb_array_elements(v_changed) x) using detail = v_changed::text;
  end if;

  v_bill := public.check_discount(p ->> 'bill_discount_reason_id', p ->> 'bill_discount_type',
              nullif(p ->> 'bill_discount_value', '')::numeric, p ->> 'bill_discount_note', 'bill', p_cashier, p_enforce_permission);
  v_bill_disc := case when v_bill is null then 0 else public.calc_discount(v_subtotal, v_bill ->> 'type', (v_bill ->> 'value')::numeric) end;
  v_total := v_subtotal - v_bill_disc;

  if v_method = 'cash' then
    v_card := 0; v_cash := v_total;
    if v_cash_received is null then v_cash_received := v_total; end if;
    if v_cash_received < v_cash then raise exception 'INSUFFICIENT_PAYMENT: cash received (Rs %) is less than the total (Rs %)', v_cash_received, v_total; end if;
    v_change := v_cash_received - v_cash;
  elsif v_method = 'card' then
    v_card := v_total; v_cash := 0; v_cash_received := null;
  else
    if v_card <= 0 or v_card >= v_total then
      raise exception 'INSUFFICIENT_PAYMENT: card amount for a split payment must be between Rs 1 and Rs %', greatest(v_total - 1, 0);
    end if;
    v_cash := v_total - v_card;
    if v_cash_received is null then v_cash_received := v_cash; end if;
    if v_cash_received < v_cash then raise exception 'INSUFFICIENT_PAYMENT: cash received (Rs %) is less than the cash part (Rs %)', v_cash_received, v_cash; end if;
    v_change := v_cash_received - v_cash;
  end if;

  update public.events set last_invoice_no = last_invoice_no + 1 where id = v_event returning last_invoice_no into v_invoice;

  insert into public.sales (
    id, event_id, invoice_no, temp_no, device_id, created_at, client_created_at, client_tz,
    cashier_id, cashier_name, subtotal, line_discount_total,
    bill_discount_type, bill_discount_value, bill_discount_amount,
    bill_discount_reason_id, bill_discount_reason_name, bill_discount_note, total,
    payment_method, cash_amount, card_amount, cash_received, change_due, card_ref, items_count, synced_from_offline
  ) values (
    v_id, v_event, v_invoice, nullif(p ->> 'temp_no', ''), nullif(p ->> 'device_id', ''), p_created_at,
    v_client_at, nullif(p ->> 'client_tz', ''),
    p_cashier, v_cashier_name, v_subtotal + v_line_disc, v_line_disc,
    case when v_bill_disc > 0 then (v_bill ->> 'type')::public.discount_type end,
    case when v_bill_disc > 0 then (v_bill ->> 'value')::numeric end, v_bill_disc,
    case when v_bill_disc > 0 then (v_bill ->> 'reason_id')::uuid end,
    case when v_bill_disc > 0 then v_bill ->> 'reason_name' end,
    case when v_bill_disc > 0 then v_bill ->> 'note' end, v_total,
    v_method::public.payment_method, v_cash, v_card, v_cash_received, v_change,
    nullif(trim(p ->> 'card_ref'), ''), v_items_count, v_offline
  );

  for v_line in select value from jsonb_array_elements(v_lines) loop
    insert into public.sale_items (sale_id, product_id, name, sku, category, unit_price, qty,
                                   discount_type, discount_value, discount_amount, line_total,
                                   discount_reason_id, discount_reason_name, discount_note,
                                   bundle_id, bundle_name, bundle_line_id, bundle_price, bundle_qty)
    values (v_id, (v_line ->> 'product_id')::uuid, v_line ->> 'name', v_line ->> 'sku', v_line ->> 'category',
            (v_line ->> 'unit_price')::bigint, (v_line ->> 'qty')::int,
            case when (v_line ->> 'discount_amount')::bigint > 0 then (v_line ->> 'discount_type')::public.discount_type end,
            case when (v_line ->> 'discount_amount')::bigint > 0 then (v_line ->> 'discount_value')::numeric end,
            (v_line ->> 'discount_amount')::bigint, (v_line ->> 'line_total')::bigint,
            case when (v_line ->> 'discount_amount')::bigint > 0 then (v_line ->> 'reason_id')::uuid end,
            case when (v_line ->> 'discount_amount')::bigint > 0 then v_line ->> 'reason_name' end,
            case when (v_line ->> 'discount_amount')::bigint > 0 then v_line ->> 'note' end,
            (v_line ->> 'bundle_id')::uuid, v_line ->> 'bundle_name', (v_line ->> 'bundle_line_id')::uuid,
            (v_line ->> 'bundle_price')::bigint, (v_line ->> 'bundle_qty')::int);
  end loop;

  for r in select product_id, qty from jsonb_to_recordset(v_req) as t(product_id uuid, qty int) loop
    update public.products set stock_qty = stock_qty - r.qty where id = r.product_id returning stock_qty into v_qty;
    insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, sale_id, user_id, created_at)
    values (v_event, r.product_id, -r.qty, v_qty, 'sale', 'Invoice #' || v_invoice, v_id, p_cashier, p_created_at);
  end loop;

  return public.sale_json(v_id);
end $$;

-- ---------- adding stock to a product that is below 0 is always fine ----------
create or replace function public.adjust_stock(
  p_product_id uuid, p_reason text, p_delta int default null, p_new_qty int default null,
  p_type public.stock_movement_type default 'adjustment'
) returns public.products
language plpgsql security definer set search_path = '' as $$
declare v public.products; v_delta int;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can adjust stock' using errcode = '42501'; end if;
  if p_type not in ('adjustment', 'initial') then raise exception 'INVALID_INPUT: invalid movement type'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'REASON_REQUIRED: please give a reason'; end if;
  if (p_delta is null) = (p_new_qty is null) then raise exception 'INVALID_INPUT: give either a change or a new quantity'; end if;
  if p_new_qty is not null and p_new_qty < 0 then raise exception 'INVALID_INPUT: quantity cannot be negative'; end if;

  select * into v from public.products where id = p_product_id for update;
  if not found then raise exception 'PRODUCT_NOT_FOUND: product does not exist'; end if;
  if v.event_id is distinct from public.current_event_id() then
    raise exception 'EVENT_CLOSED: stock of a closed event cannot change';
  end if;

  v_delta := coalesce(p_delta, p_new_qty - v.stock_qty);
  if v_delta = 0 then return v; end if;
  if v_delta < 0 and v.stock_qty + v_delta < 0 then raise exception 'NEGATIVE_STOCK: only % in stock', v.stock_qty; end if;

  update public.products set stock_qty = stock_qty + v_delta where id = p_product_id returning * into v;
  insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, user_id)
  values (v.event_id, v.id, v_delta, v.stock_qty, p_type, trim(p_reason), auth.uid());
  return v;
end $$;

create or replace function public.import_products(p_rows jsonb, p_stock_mode text default 'set')
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb; i int := 0; v_ins int := 0; v_upd int := 0;
  v_id uuid; v_old int; v_new int; v_name text; v_sku text; v_cat text;
  v_price bigint; v_qty int; v_thr int;
  v_event uuid;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can import products' using errcode = '42501'; end if;
  v_event := public.require_open_event();
  if p_stock_mode not in ('set', 'add') then raise exception 'INVALID_INPUT: stock mode must be set or add'; end if;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'INVALID_INPUT: rows must be an array'; end if;

  for r in select value from jsonb_array_elements(p_rows) loop
    i := i + 1;
    v_name := nullif(trim(r ->> 'name'), '');
    v_sku  := nullif(trim(r ->> 'sku'), '');
    v_cat  := nullif(trim(r ->> 'category'), '');
    if v_name is null then raise exception 'ROW_INVALID: row % has no name', i; end if;
    begin
      v_price := case when nullif(trim(r ->> 'price'), '') is null then null else round((r ->> 'price')::numeric)::bigint end;
      v_qty   := case when nullif(trim(r ->> 'stock_qty'), '') is null then null else (r ->> 'stock_qty')::numeric::int end;
      v_thr   := case when nullif(trim(r ->> 'low_stock_threshold'), '') is null then null else (r ->> 'low_stock_threshold')::numeric::int end;
    exception when others then
      raise exception 'ROW_INVALID: row % (%) has an invalid number', i, v_name;
    end;
    if v_price < 0 or v_thr < 0 or (p_stock_mode = 'set' and v_qty < 0) then
      raise exception 'ROW_INVALID: row % (%) has a negative value', i, v_name;
    end if;

    v_id := null;
    if v_sku is not null then
      select id, stock_qty into v_id, v_old from public.products where event_id = v_event and sku = v_sku for update;
    else
      select id, stock_qty into v_id, v_old from public.products
       where event_id = v_event and sku is null and lower(name) = lower(v_name) limit 1 for update;
    end if;

    if v_id is null then
      if v_price is null then raise exception 'ROW_INVALID: row % (%) is a new product and needs a price', i, v_name; end if;
      if coalesce(v_qty, 0) < 0 then raise exception 'ROW_INVALID: row % (%) has negative stock', i, v_name; end if;
      insert into public.products (event_id, name, sku, category, price, stock_qty, low_stock_threshold)
      values (v_event, v_name, v_sku, coalesce(v_cat, 'General'), v_price, coalesce(v_qty, 0), coalesce(v_thr, 5))
      returning id into v_id;
      if coalesce(v_qty, 0) > 0 then
        insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, user_id)
        values (v_event, v_id, v_qty, v_qty, 'import', 'CSV import (new product)', auth.uid());
      end if;
      v_ins := v_ins + 1;
    else
      v_new := case when v_qty is null then v_old when p_stock_mode = 'set' then v_qty else v_old + v_qty end;
      if v_new < 0 and v_new < v_old then raise exception 'ROW_INVALID: row % (%) would make stock negative', i, v_name; end if;
      update public.products
         set name = v_name, category = coalesce(v_cat, category), price = coalesce(v_price, price),
             low_stock_threshold = coalesce(v_thr, low_stock_threshold), stock_qty = v_new
       where id = v_id;
      if v_new <> v_old then
        insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, user_id)
        values (v_event, v_id, v_new - v_old, v_new, 'import', 'CSV import (' || p_stock_mode || ')', auth.uid());
      end if;
      v_upd := v_upd + 1;
    end if;
  end loop;

  perform public.write_audit('product.import', 'product', null,
    jsonb_build_object('inserted', v_ins, 'updated', v_upd, 'stock_mode', p_stock_mode, 'event_id', v_event));
  return jsonb_build_object('inserted', v_ins, 'updated', v_upd);
end $$;

-- ---------- closing count: units sold without recorded stock ----------
create or replace function public.settle_event_stock(p_event uuid, p_rows jsonb default '[]'::jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ev     public.events;
  r        record;
  v_row    jsonb;
  v_cat    text;
  v_n      int;
  v_left   int;
  v_tot    jsonb := '{"trial":0,"damaged":0,"gift":0,"missing":0,"returned":0,"oversold":0,"products":0}'::jsonb;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can do the closing stock count' using errcode = '42501'; end if;
  select * into v_ev from public.events where id = p_event for update;
  if v_ev.id is null then raise exception 'NOT_FOUND: event not found'; end if;
  if v_ev.status <> 'open' then raise exception 'EVENT_CLOSED: this event is already closed'; end if;
  if jsonb_typeof(coalesce(p_rows, '[]'::jsonb)) <> 'array' then raise exception 'INVALID_INPUT: rows must be a list'; end if;

  -- every listed product must belong to this event
  if exists (select 1 from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) x
              left join public.products p on p.id = nullif(x ->> 'product_id', '')::uuid
             where p.id is null or p.event_id <> p_event) then
    raise exception 'PRODUCT_NOT_FOUND: a product in the count is not part of this event';
  end if;

  for r in select * from public.products where event_id = p_event and stock_qty <> 0 order by name, id for update loop
    if r.stock_qty < 0 then
      -- sold more than was recorded: those units must have been there, so record them as received
      insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, user_id)
      values (p_event, r.id, -r.stock_qty, 0, 'closing', 'Closing: sold without recorded stock', auth.uid());
      update public.products set stock_qty = 0 where id = r.id;
      v_tot := jsonb_set(v_tot, '{oversold}', to_jsonb((v_tot ->> 'oversold')::int - r.stock_qty));
      v_tot := jsonb_set(v_tot, '{products}', to_jsonb((v_tot ->> 'products')::int + 1));
      continue;
    end if;
    select x into v_row from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) x where (x ->> 'product_id')::uuid = r.id limit 1;
    v_left := r.stock_qty;

    foreach v_cat in array array['trial', 'damaged', 'gift', 'missing'] loop
      begin
        v_n := coalesce(nullif(v_row ->> v_cat, '')::numeric, 0);
        if v_n <> coalesce(nullif(v_row ->> v_cat, '')::numeric, 0) then raise exception 'x'; end if;
      exception when others then
        raise exception 'INVALID_INPUT: "%" — % must be a whole number', r.name, v_cat;
      end;
      if v_n < 0 then raise exception 'INVALID_INPUT: "%" — % cannot be negative', r.name, v_cat; end if;
      if v_n > v_left then
        raise exception 'INVALID_INPUT: "%" — trials, damaged, gifts and missing add up to more than the % in stock', r.name, r.stock_qty;
      end if;
      if v_n > 0 then
        v_left := v_left - v_n;
        insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, user_id, closing_category)
        values (p_event, r.id, -v_n, v_left, 'closing',
                'Closing: ' || case v_cat when 'trial' then 'trials' when 'damaged' then 'damaged / expired'
                                          when 'gift' then 'gifts / FOC' else 'missing' end,
                auth.uid(), v_cat);
        v_tot := jsonb_set(v_tot, array[v_cat], to_jsonb((v_tot ->> v_cat)::int + v_n));
      end if;
    end loop;

    if v_left > 0 then
      insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, user_id, closing_category)
      values (p_event, r.id, -v_left, 0, 'closing', 'Closing: returned', auth.uid(), 'returned');
      v_tot := jsonb_set(v_tot, '{returned}', to_jsonb((v_tot ->> 'returned')::int + v_left));
    end if;

    update public.products set stock_qty = 0 where id = r.id;
    v_tot := jsonb_set(v_tot, '{products}', to_jsonb((v_tot ->> 'products')::int + 1));
  end loop;

  perform public.write_audit('stock.closing', 'event', p_event::text, v_tot || jsonb_build_object('name', v_ev.name));
  return v_tot;
end $$;

create or replace function public.closing_stock_report(p_event uuid)
returns table (
  product_id uuid, name text, sku text, category text, price bigint,
  received int, sold int, trial int, damaged int, gift int, missing int, returned int, left_now int
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  return query
  select p.id, p.name, p.sku, p.category, p.price::bigint,
         coalesce(sum(m.delta) filter (where m.type in ('initial', 'import', 'adjustment') or (m.type = 'closing' and m.closing_category is null)), 0)::int,
         (-coalesce(sum(m.delta) filter (where m.type in ('sale', 'void')), 0))::int,
         (-coalesce(sum(m.delta) filter (where m.closing_category = 'trial'), 0))::int,
         (-coalesce(sum(m.delta) filter (where m.closing_category = 'damaged'), 0))::int,
         (-coalesce(sum(m.delta) filter (where m.closing_category = 'gift'), 0))::int,
         (-coalesce(sum(m.delta) filter (where m.closing_category = 'missing'), 0))::int,
         (-coalesce(sum(m.delta) filter (where m.closing_category = 'returned'), 0))::int,
         p.stock_qty
    from public.products p
    left join public.stock_movements m on m.product_id = p.id
   where p.event_id = p_event
   group by p.id
   order by p.category, p.name;
end $$;

create or replace function public.close_event_checks(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_cash jsonb; v_jobs int; v_sales int; v_total bigint; v_units int; v_over int;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(x order by x ->> 'cashier'), '[]'::jsonb) into v_cash from (
    select jsonb_build_object('cashier', pr.full_name, 'outstanding',
             coalesce((select sum(amount) from public.cashier_cash_entries e where e.event_id = p_id and e.cashier_id = pr.id and e.type = 'float'), 0)
           + coalesce((select sum(cash_amount) from public.sales s where s.event_id = p_id and s.cashier_id = pr.id and s.status = 'completed'), 0)
           - coalesce((select sum(amount) from public.cashier_cash_entries e where e.event_id = p_id and e.cashier_id = pr.id and e.type = 'collection'), 0)) as x
      from public.profiles pr
  ) t where (x ->> 'outstanding')::bigint <> 0;
  select count(*) into v_jobs from public.print_jobs j join public.sales s on s.id = j.sale_id
   where s.event_id = p_id and j.status in ('queued', 'printing');
  select count(*), coalesce(sum(total), 0) into v_sales, v_total from public.sales where event_id = p_id and status = 'completed';
  select coalesce(sum(greatest(stock_qty, 0)), 0), coalesce(sum(greatest(-stock_qty, 0)), 0) into v_units, v_over from public.products where event_id = p_id;
  return jsonb_build_object('cash_outstanding', v_cash, 'print_jobs_pending', v_jobs, 'invoices', v_sales, 'total', v_total,
                            'stock_units_left', v_units, 'stock_units_oversold', v_over);
end $$;
