-- =====================================================================
-- Event POS — 012: fixed bundles
--   A bundle = fixed products × qty sold together at one price (e.g. A+B+C, list Rs 6,000, for Rs 5,000).
--   At sale time it is expanded into its products: stock comes off each one, and the saving is
--   spread over them in proportion to their list value (remainder on the last), recorded as a
--   "Bundle" discount — so item reports, stock and totals all stay exact.
-- =====================================================================

create table public.bundles (
  id          uuid primary key default gen_random_uuid(),
  event_id    uuid not null default public.current_event_id() references public.events (id),
  name        text not null check (length(trim(name)) > 0),
  sku         text check (sku is null or length(trim(sku)) > 0),
  price       bigint not null check (price >= 0),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (event_id, sku)
);
create table public.bundle_items (
  bundle_id   uuid not null references public.bundles (id) on delete cascade,
  product_id  uuid not null references public.products (id) on delete restrict,
  qty         int not null check (qty > 0),
  primary key (bundle_id, product_id)
);

alter table public.sale_items
  add column bundle_id uuid references public.bundles (id),
  add column bundle_name text,
  add column bundle_line_id uuid,
  add column bundle_price bigint,
  add column bundle_qty int;

alter table public.bundles enable row level security;
alter table public.bundle_items enable row level security;
grant select, delete on public.bundles, public.bundle_items to authenticated;
grant insert (event_id, name, sku, price, active) on public.bundles to authenticated;
grant update (name, sku, price, active) on public.bundles to authenticated;
grant insert (bundle_id, product_id, qty) on public.bundle_items to authenticated;
grant update (qty) on public.bundle_items to authenticated;

create policy bundles_select on public.bundles for select to authenticated
  using ((select public.is_admin()) or ((select public.is_staff()) and event_id = (select public.current_event_id())));
create policy bundles_write on public.bundles for all to authenticated
  using ((select public.is_admin()) and event_id = (select public.current_event_id()))
  with check ((select public.is_admin()) and event_id = (select public.current_event_id()));
create policy bundle_items_select on public.bundle_items for select to authenticated
  using (exists (select 1 from public.bundles b where b.id = bundle_id));  -- visible when its bundle is
create policy bundle_items_write on public.bundle_items for all to authenticated
  using ((select public.is_admin()) and exists (select 1 from public.bundles b where b.id = bundle_id and b.event_id = (select public.current_event_id())))
  with check ((select public.is_admin())
              and exists (select 1 from public.bundles b join public.products p on p.event_id = b.event_id
                          where b.id = bundle_id and p.id = product_id and b.event_id = (select public.current_event_id())));

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'bundles') then
    alter publication supabase_realtime add table public.bundles;
  end if;
end $$;

-- ---------- process_sale: + bundles ----------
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

  perform 1 from public.products where id in (select product_id from jsonb_to_recordset(v_req) as t(product_id uuid, qty int)) order by id for update;
  for r in select q.product_id, q.qty, pr.id as found, pr.name, pr.stock_qty, pr.active, pr.event_id
             from jsonb_to_recordset(v_req) as q(product_id uuid, qty int) left join public.products pr on pr.id = q.product_id loop
    if r.found is null or r.event_id <> v_event then raise exception 'PRODUCT_NOT_FOUND: a product in the cart is not part of this event'; end if;
    if not r.active and not v_offline then raise exception 'PRODUCT_INACTIVE: "%" is no longer for sale', r.name; end if;
    if r.stock_qty < r.qty then
      v_short := v_short || jsonb_build_object('product_id', r.product_id, 'name', r.name, 'requested', r.qty, 'available', r.stock_qty);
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

-- bundle savings are not "discounts given" — keep them out of the discount report
create or replace function public.discount_report(p_from date, p_to date, p_tz text, p_event uuid default null)
returns table (reason text, level text, cashier text, invoice_no bigint, sold_at timestamptz, item text, amount bigint, note text)
language plpgsql stable security definer set search_path = '' as $$
declare v_event uuid := coalesce(p_event, public.current_event_id());
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  return query
  select coalesce(i.discount_reason_name, '(no reason)'), 'item'::text, s.cashier_name, s.invoice_no, public.sale_time(s), i.name, i.discount_amount, i.discount_note
    from public.sale_items i join public.sales s on s.id = i.sale_id
   where s.event_id = v_event and s.status = 'completed' and i.discount_amount > 0 and i.bundle_id is null
     and public.sale_time(s) >= (p_from::timestamp at time zone p_tz) and public.sale_time(s) < ((p_to + 1)::timestamp at time zone p_tz)
  union all
  select coalesce(s.bill_discount_reason_name, '(no reason)'), 'bill'::text, s.cashier_name, s.invoice_no, public.sale_time(s), null, s.bill_discount_amount, s.bill_discount_note
    from public.sales s
   where s.event_id = v_event and s.status = 'completed' and s.bill_discount_amount > 0
     and public.sale_time(s) >= (p_from::timestamp at time zone p_tz) and public.sale_time(s) < ((p_to + 1)::timestamp at time zone p_tz)
  order by 5;
end $$;

-- copying an event's catalog also copies its bundles (products matched by SKU, else by name)
create or replace function public.copy_bundles(p_from uuid, p_to uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare b record; v_new uuid;
begin
  for b in select * from public.bundles where event_id = p_from loop
    insert into public.bundles (event_id, name, sku, price, active) values (p_to, b.name, b.sku, b.price, b.active) returning id into v_new;
    insert into public.bundle_items (bundle_id, product_id, qty)
    select v_new, np.id, bi.qty
      from public.bundle_items bi
      join public.products op on op.id = bi.product_id
      join public.products np on np.event_id = p_to
        and ((op.sku is not null and np.sku = op.sku) or (op.sku is null and np.sku is null and lower(np.name) = lower(op.name)))
     where bi.bundle_id = b.id
    on conflict do nothing;
  end loop;
end $$;

create or replace function public.open_event(
  p_name text, p_start_date date, p_days int, p_opening_float bigint, p_copy_catalog_from uuid default null
) returns public.events
language plpgsql security definer set search_path = '' as $$
declare v public.events; v_name text;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can start an event' using errcode = '42501'; end if;
  if public.current_event_id() is not null then raise exception 'EVENT_OPEN: close the current event before starting a new one'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'INVALID_INPUT: give the event a name'; end if;
  select full_name into v_name from public.profiles where id = auth.uid();
  insert into public.events (name, start_date, days, opening_float, opened_by, opened_by_name)
  values (trim(p_name), p_start_date, coalesce(p_days, 4), coalesce(p_opening_float, 0), auth.uid(), v_name)
  returning * into v;
  if p_copy_catalog_from is not null then
    insert into public.products (event_id, name, sku, category, price, stock_qty, low_stock_threshold, active)
    select v.id, name, sku, category, price, 0, low_stock_threshold, active from public.products where event_id = p_copy_catalog_from;
    perform public.copy_bundles(p_copy_catalog_from, v.id);
  end if;
  perform public.write_audit('event.open', 'event', v.id::text, jsonb_build_object('name', v.name, 'copied_catalog_from', p_copy_catalog_from));
  return v;
end $$;

revoke execute on function public.process_sale(jsonb, uuid, timestamptz, boolean) from public, anon, authenticated;
revoke execute on function public.copy_bundles(uuid, uuid) from public, anon, authenticated;
