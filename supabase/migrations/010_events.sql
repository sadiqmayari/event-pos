-- =====================================================================
-- Event POS — 010: events
--
-- Every event keeps its OWN products, stock, sales, invoice numbers (#1…),
-- stock ledger and cash records. Nothing is shared between events.
--   * at most one event is OPEN at a time; it must be closed before the next opens
--   * a closed event is read-only (no sales, voids, stock changes, cash entries)
--   * an offline sale made before the event closed may still sync into it
-- Existing data is moved into one event built from the old settings.
-- =====================================================================

create table public.events (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (length(trim(name)) > 0),
  start_date       date,
  days             int not null default 4 check (days between 1 and 31),
  status           text not null default 'open' check (status in ('open', 'closed')),
  opening_float    bigint not null default 0 check (opening_float >= 0),
  last_invoice_no  bigint not null default 0,
  opened_at        timestamptz not null default now(),
  opened_by        uuid references public.profiles (id),
  opened_by_name   text,
  closed_at        timestamptz,
  closed_by        uuid references public.profiles (id),
  closed_by_name   text,
  close_summary    jsonb
);
create unique index events_one_open on public.events ((true)) where status = 'open';

-- move the current single event into the table
insert into public.events (name, start_date, days, opening_float, last_invoice_no)
select s.event_name, s.event_start_date, s.event_days, s.opening_float,
       coalesce((select last_no from public.invoice_counter where id = 1), 0)
  from public.settings s where s.id = 1;

create or replace function public.current_event_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.events where status = 'open' limit 1;
$$;

-- ---------- event_id everywhere ----------
alter table public.products add column event_id uuid references public.events (id);
alter table public.sales add column event_id uuid references public.events (id);
alter table public.stock_movements add column event_id uuid references public.events (id);
alter table public.cashier_cash_entries add column event_id uuid references public.events (id);
alter table public.cash_counts add column event_id uuid references public.events (id);

update public.products set event_id = (select id from public.events limit 1);
update public.sales set event_id = (select id from public.events limit 1);
update public.stock_movements set event_id = (select id from public.events limit 1);
update public.cashier_cash_entries set event_id = (select id from public.events limit 1);
update public.cash_counts set event_id = (select id from public.events limit 1);

alter table public.products alter column event_id set not null, alter column event_id set default public.current_event_id();
alter table public.sales alter column event_id set not null;
alter table public.stock_movements alter column event_id set not null, alter column event_id set default public.current_event_id();
alter table public.cashier_cash_entries alter column event_id set not null;
alter table public.cash_counts alter column event_id set not null;

create index products_event_idx on public.products (event_id);
create index sales_event_idx on public.sales (event_id, created_at desc);

-- SKUs and invoice numbers are unique within an event, not across events
alter table public.products drop constraint if exists products_sku_key;
alter table public.products add constraint products_event_sku_key unique (event_id, sku);
alter table public.sales drop constraint if exists sales_invoice_no_key;
alter table public.sales add constraint sales_event_invoice_key unique (event_id, invoice_no);

-- the invoice counter now lives on each event
drop table public.invoice_counter;

-- event fields no longer edited in settings (kept for old clients; unused)
revoke update (event_name, event_start_date, event_days, opening_float) on public.settings from authenticated;

-- ---------- RLS ----------
alter table public.events enable row level security;
grant select on public.events to authenticated;
create policy events_select on public.events for select to authenticated using ((select public.is_staff()));

-- products: cashiers see the open event only; admins every event (the app filters by event).
-- Only the OPEN event's products can be added, edited or deleted.
drop policy if exists products_select on public.products;
create policy products_select on public.products for select to authenticated
  using ((select public.is_admin()) or ((select public.is_staff()) and event_id = (select public.current_event_id())));
drop policy if exists products_insert on public.products;
create policy products_insert on public.products for insert to authenticated
  with check ((select public.is_admin()) and event_id = (select public.current_event_id()));
drop policy if exists products_update on public.products;
create policy products_update on public.products for update to authenticated
  using ((select public.is_admin()) and event_id = (select public.current_event_id()))
  with check ((select public.is_admin()) and event_id = (select public.current_event_id()));
drop policy if exists products_delete on public.products;
create policy products_delete on public.products for delete to authenticated
  using ((select public.is_admin()) and event_id = (select public.current_event_id()));

do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'events') then
    alter publication supabase_realtime add table public.events;
  end if;
end $$;

-- helper: the open event or an error
create or replace function public.require_open_event() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare v uuid := public.current_event_id();
begin
  if v is null then raise exception 'NO_OPEN_EVENT: no event is open. An admin must start an event first.'; end if;
  return v;
end $$;

-- ---------- open / update / close ----------
create or replace function public.open_event(
  p_name text, p_start_date date, p_days int, p_opening_float bigint, p_copy_catalog_from uuid default null
) returns public.events
language plpgsql security definer set search_path = '' as $$
declare v public.events; v_name text;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can start an event' using errcode = '42501'; end if;
  if public.current_event_id() is not null then
    raise exception 'EVENT_OPEN: close the current event before starting a new one';
  end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'INVALID_INPUT: give the event a name'; end if;
  select full_name into v_name from public.profiles where id = auth.uid();
  insert into public.events (name, start_date, days, opening_float, opened_by, opened_by_name)
  values (trim(p_name), p_start_date, coalesce(p_days, 4), coalesce(p_opening_float, 0), auth.uid(), v_name)
  returning * into v;

  if p_copy_catalog_from is not null then
    -- copy the product LIST only: names, SKUs, prices; stock starts at 0, no sales, no history
    insert into public.products (event_id, name, sku, category, price, stock_qty, low_stock_threshold, active)
    select v.id, name, sku, category, price, 0, low_stock_threshold, active
      from public.products where event_id = p_copy_catalog_from;
  end if;

  perform public.write_audit('event.open', 'event', v.id::text,
    jsonb_build_object('name', v.name, 'copied_catalog_from', p_copy_catalog_from));
  return v;
end $$;

create or replace function public.update_event(p_id uuid, p_name text, p_start_date date, p_days int, p_opening_float bigint)
returns public.events
language plpgsql security definer set search_path = '' as $$
declare v public.events;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  update public.events
     set name = coalesce(nullif(trim(p_name), ''), name), start_date = p_start_date,
         days = coalesce(p_days, days), opening_float = coalesce(p_opening_float, opening_float)
   where id = p_id and status = 'open'
  returning * into v;
  if v.id is null then raise exception 'EVENT_CLOSED: only the open event can be edited'; end if;
  return v;
end $$;

-- what still needs doing before closing (shown in the app; closing is not blocked by it)
create or replace function public.close_event_checks(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_cash jsonb; v_jobs int; v_sales int; v_total bigint;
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
  return jsonb_build_object('cash_outstanding', v_cash, 'print_jobs_pending', v_jobs, 'invoices', v_sales, 'total', v_total);
end $$;

create or replace function public.close_event(p_id uuid) returns public.events
language plpgsql security definer set search_path = '' as $$
declare v public.events; v_summary jsonb;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can close an event' using errcode = '42501'; end if;
  select * into v from public.events where id = p_id for update;  -- waits for sales in progress
  if v.id is null then raise exception 'NOT_FOUND: event not found'; end if;
  if v.status = 'closed' then raise exception 'EVENT_CLOSED: this event is already closed'; end if;

  select jsonb_build_object(
    'invoices', count(*) filter (where status = 'completed'),
    'total', coalesce(sum(total) filter (where status = 'completed'), 0),
    'cash', coalesce(sum(cash_amount) filter (where status = 'completed'), 0),
    'card', coalesce(sum(card_amount) filter (where status = 'completed'), 0),
    'items', coalesce(sum(items_count) filter (where status = 'completed'), 0),
    'voided_invoices', count(*) filter (where status = 'voided'),
    'stock_units_left', (select coalesce(sum(stock_qty), 0) from public.products where event_id = p_id),
    'checks', public.close_event_checks(p_id))
    into v_summary
    from public.sales where event_id = p_id;

  update public.events
     set status = 'closed', closed_at = now(), closed_by = auth.uid(),
         closed_by_name = (select full_name from public.profiles where id = auth.uid()), close_summary = v_summary
   where id = p_id returning * into v;
  perform public.write_audit('event.close', 'event', p_id::text, v_summary || jsonb_build_object('name', v.name));
  return v;
end $$;

-- ---------- stock functions: open event only ----------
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
  if v.stock_qty + v_delta < 0 then raise exception 'NEGATIVE_STOCK: only % in stock', v.stock_qty; end if;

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
      if v_new < 0 then raise exception 'ROW_INVALID: row % (%) would make stock negative', i, v_name; end if;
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

-- ---------- sale processing, event-aware ----------
create or replace function public.process_sale(p jsonb, p_cashier uuid, p_created_at timestamptz default now())
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_offline boolean := coalesce((p ->> 'offline')::boolean, false);
  v_client_at timestamptz := nullif(p ->> 'client_created_at', '')::timestamptz;
  v_event uuid;
  v_ev public.events;
  v_cashier_name text;
  v_item jsonb; v_prod public.products; v_qty int; v_price bigint; v_gross bigint; v_disc bigint;
  v_subtotal bigint := 0; v_line_disc bigint := 0;
  v_bill_type text := nullif(p ->> 'bill_discount_type', '');
  v_bill_value numeric := nullif(p ->> 'bill_discount_value', '')::numeric;
  v_bill_disc bigint; v_total bigint;
  v_method text := p ->> 'payment_method';
  v_cash_received bigint := nullif(p ->> 'cash_received', '')::numeric;
  v_card bigint := coalesce(nullif(p ->> 'card_amount', '')::numeric, 0);
  v_cash bigint; v_change bigint := 0; v_invoice bigint; v_items_count int := 0;
  v_short jsonb := '[]'::jsonb; v_changed jsonb := '[]'::jsonb; v_lines jsonb := '[]'::jsonb;
  v_req jsonb; v_line jsonb; r record;
begin
  begin
    v_id := (p ->> 'id')::uuid;
  exception when others then
    raise exception 'INVALID_INPUT: sale id must be a uuid';
  end;
  if v_id is null then raise exception 'INVALID_INPUT: sale id is required'; end if;

  perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  if exists (select 1 from public.sales where id = v_id) then
    return public.sale_json(v_id);
  end if;

  -- which event: the one the device sold in (offline), else the open event
  begin
    v_event := nullif(p ->> 'event_id', '')::uuid;
  exception when others then
    raise exception 'INVALID_INPUT: bad event id';
  end;
  v_event := coalesce(v_event, public.current_event_id());
  if v_event is null then raise exception 'NO_OPEN_EVENT: no event is open. An admin must start an event first.'; end if;
  select * into v_ev from public.events where id = v_event for update;  -- also guards the invoice counter
  if v_ev.id is null then raise exception 'NOT_FOUND: event not found'; end if;
  if v_ev.status = 'closed' and not (v_offline and v_client_at is not null and v_client_at < v_ev.closed_at) then
    raise exception 'EVENT_CLOSED: the event "%" is closed; no more sales can be recorded in it', v_ev.name;
  end if;

  if jsonb_typeof(p -> 'items') <> 'array' or jsonb_array_length(p -> 'items') = 0 then
    raise exception 'EMPTY_CART: the cart is empty';
  end if;
  if v_method is null or v_method not in ('cash', 'card', 'split') then
    raise exception 'INVALID_INPUT: payment method must be cash, card or split';
  end if;
  select full_name into v_cashier_name from public.profiles where id = p_cashier;
  if v_cashier_name is null then raise exception 'NOT_AUTHORIZED: unknown cashier'; end if;

  for v_item in select value from jsonb_array_elements(p -> 'items') loop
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
            from jsonb_array_elements(p -> 'items') x group by 1) t;

  perform 1 from public.products where id in (select product_id from jsonb_to_recordset(v_req) as t(product_id uuid, qty int))
   order by id for update;

  for r in select q.product_id, q.qty, pr.id as found, pr.name, pr.stock_qty, pr.active, pr.event_id
             from jsonb_to_recordset(v_req) as q(product_id uuid, qty int)
             left join public.products pr on pr.id = q.product_id loop
    if r.found is null or r.event_id <> v_event then
      raise exception 'PRODUCT_NOT_FOUND: a product in the cart is not part of this event';
    end if;
    if not r.active and not v_offline then raise exception 'PRODUCT_INACTIVE: "%" is no longer for sale', r.name; end if;
    if r.stock_qty < r.qty then
      v_short := v_short || jsonb_build_object('product_id', r.product_id, 'name', r.name, 'requested', r.qty, 'available', r.stock_qty);
    end if;
  end loop;
  if jsonb_array_length(v_short) > 0 then
    raise exception 'INSUFFICIENT_STOCK: not enough stock for %',
      (select string_agg(x ->> 'name', ', ') from jsonb_array_elements(v_short) x) using detail = v_short::text;
  end if;

  for v_item in select value from jsonb_array_elements(p -> 'items') loop
    select * into v_prod from public.products where id = (v_item ->> 'product_id')::uuid;
    v_qty := (v_item ->> 'qty')::int;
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
    v_disc := public.calc_discount(v_gross, nullif(v_item ->> 'discount_type', ''), nullif(v_item ->> 'discount_value', '')::numeric);
    v_subtotal := v_subtotal + (v_gross - v_disc);
    v_line_disc := v_line_disc + v_disc;
    v_items_count := v_items_count + v_qty;
    v_lines := v_lines || jsonb_build_object(
      'product_id', v_prod.id, 'name', v_prod.name, 'sku', v_prod.sku, 'category', v_prod.category,
      'unit_price', v_price, 'qty', v_qty,
      'discount_type', nullif(v_item ->> 'discount_type', ''),
      'discount_value', nullif(v_item ->> 'discount_value', '')::numeric,
      'discount_amount', v_disc, 'line_total', v_gross - v_disc);
  end loop;
  if jsonb_array_length(v_changed) > 0 then
    raise exception 'PRICE_CHANGED: price changed for %',
      (select string_agg(x ->> 'name', ', ') from jsonb_array_elements(v_changed) x) using detail = v_changed::text;
  end if;

  v_bill_disc := public.calc_discount(v_subtotal, v_bill_type, v_bill_value);
  v_total := v_subtotal - v_bill_disc;

  if v_method = 'cash' then
    v_card := 0; v_cash := v_total;
    if v_cash_received is null then v_cash_received := v_total; end if;
    if v_cash_received < v_cash then
      raise exception 'INSUFFICIENT_PAYMENT: cash received (Rs %) is less than the total (Rs %)', v_cash_received, v_total;
    end if;
    v_change := v_cash_received - v_cash;
  elsif v_method = 'card' then
    v_card := v_total; v_cash := 0; v_cash_received := null;
  else
    if v_card <= 0 or v_card >= v_total then
      raise exception 'INSUFFICIENT_PAYMENT: card amount for a split payment must be between Rs 1 and Rs %', greatest(v_total - 1, 0);
    end if;
    v_cash := v_total - v_card;
    if v_cash_received is null then v_cash_received := v_cash; end if;
    if v_cash_received < v_cash then
      raise exception 'INSUFFICIENT_PAYMENT: cash received (Rs %) is less than the cash part (Rs %)', v_cash_received, v_cash;
    end if;
    v_change := v_cash_received - v_cash;
  end if;

  update public.events set last_invoice_no = last_invoice_no + 1 where id = v_event returning last_invoice_no into v_invoice;

  insert into public.sales (
    id, event_id, invoice_no, temp_no, device_id, created_at, client_created_at, client_tz,
    cashier_id, cashier_name, subtotal, line_discount_total,
    bill_discount_type, bill_discount_value, bill_discount_amount, total,
    payment_method, cash_amount, card_amount, cash_received, change_due, card_ref, items_count, synced_from_offline
  ) values (
    v_id, v_event, v_invoice, nullif(p ->> 'temp_no', ''), nullif(p ->> 'device_id', ''), p_created_at,
    v_client_at, nullif(p ->> 'client_tz', ''),
    p_cashier, v_cashier_name, v_subtotal + v_line_disc, v_line_disc,
    v_bill_type::public.discount_type, case when v_bill_disc > 0 then v_bill_value end, v_bill_disc, v_total,
    v_method::public.payment_method, v_cash, v_card, v_cash_received, v_change,
    nullif(trim(p ->> 'card_ref'), ''), v_items_count, v_offline
  );

  for v_line in select value from jsonb_array_elements(v_lines) loop
    insert into public.sale_items (sale_id, product_id, name, sku, category, unit_price, qty,
                                   discount_type, discount_value, discount_amount, line_total)
    values (v_id, (v_line ->> 'product_id')::uuid, v_line ->> 'name', v_line ->> 'sku', v_line ->> 'category',
            (v_line ->> 'unit_price')::bigint, (v_line ->> 'qty')::int,
            case when (v_line ->> 'discount_amount')::bigint > 0 then (v_line ->> 'discount_type')::public.discount_type end,
            case when (v_line ->> 'discount_amount')::bigint > 0 then (v_line ->> 'discount_value')::numeric end,
            (v_line ->> 'discount_amount')::bigint, (v_line ->> 'line_total')::bigint);
  end loop;

  for r in select product_id, qty from jsonb_to_recordset(v_req) as t(product_id uuid, qty int) loop
    update public.products set stock_qty = stock_qty - r.qty where id = r.product_id returning stock_qty into v_qty;
    insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, sale_id, user_id, created_at)
    values (v_event, r.product_id, -r.qty, v_qty, 'sale', 'Invoice #' || v_invoice, v_id, p_cashier, p_created_at);
  end loop;

  return public.sale_json(v_id);
end $$;

-- receipts of past events need their event's name
create or replace function public.sale_json(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(s)
         || jsonb_build_object('event_name', (select e.name from public.events e where e.id = s.event_id))
         || jsonb_build_object('items', coalesce((
              select jsonb_agg(to_jsonb(i) - 'sale_id' order by i.id)
                from public.sale_items i where i.sale_id = s.id), '[]'::jsonb))
    from public.sales s where s.id = p_id;
$$;

create or replace function public.void_sale(p_sale_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_sale public.sales; v_name text; r record; v_qty int;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can void sales' using errcode = '42501'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'REASON_REQUIRED: please give a reason for the void'; end if;
  select * into v_sale from public.sales where id = p_sale_id for update;
  if not found then raise exception 'SALE_NOT_FOUND: sale does not exist'; end if;
  if v_sale.event_id is distinct from public.current_event_id() then
    raise exception 'EVENT_CLOSED: sales of a closed event cannot be voided';
  end if;
  if v_sale.status = 'voided' then raise exception 'ALREADY_VOIDED: invoice #% is already voided', v_sale.invoice_no; end if;
  select full_name into v_name from public.profiles where id = auth.uid();

  perform 1 from public.products where id in (select product_id from public.sale_items where sale_id = p_sale_id) order by id for update;
  for r in select product_id, sum(qty)::int as qty from public.sale_items where sale_id = p_sale_id group by product_id order by product_id loop
    update public.products set stock_qty = stock_qty + r.qty where id = r.product_id returning stock_qty into v_qty;
    insert into public.stock_movements (event_id, product_id, delta, qty_after, type, reason, sale_id, user_id)
    values (v_sale.event_id, r.product_id, r.qty, v_qty, 'void', 'Void of invoice #' || v_sale.invoice_no || ': ' || trim(p_reason), p_sale_id, auth.uid());
  end loop;
  update public.sales set status = 'voided', voided_at = now(), voided_by = auth.uid(), voided_by_name = v_name, void_reason = trim(p_reason)
   where id = p_sale_id;
  perform public.write_audit('sale.void', 'sale', p_sale_id::text,
    jsonb_build_object('invoice_no', v_sale.invoice_no, 'total', v_sale.total, 'reason', trim(p_reason)));
  return public.sale_json(p_sale_id);
end $$;

-- ---------- reports: per event (p_event null = the open event) ----------
drop function if exists public.daily_summary(date, date, text);
create function public.daily_summary(p_from date, p_to date, p_tz text, p_event uuid default null)
returns table (day date, invoices int, items int, gross bigint, discounts bigint, total bigint,
               cash bigint, card bigint, voided_invoices int, voided_total bigint)
language plpgsql stable security definer set search_path = '' as $$
declare v_event uuid := coalesce(p_event, public.current_event_id());
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  return query
  with d as (select generate_series(p_from, p_to, interval '1 day')::date as day),
  s as (
    select (public.sale_time(x) at time zone p_tz)::date as day, x.*
      from public.sales x
     where x.event_id = v_event
       and public.sale_time(x) >= (p_from::timestamp at time zone p_tz)
       and public.sale_time(x) <  ((p_to + 1)::timestamp at time zone p_tz)
  )
  select d.day,
         count(s.id) filter (where s.status = 'completed')::int,
         coalesce(sum(s.items_count) filter (where s.status = 'completed'), 0)::int,
         coalesce(sum(s.subtotal) filter (where s.status = 'completed'), 0)::bigint,
         coalesce(sum(s.line_discount_total + s.bill_discount_amount) filter (where s.status = 'completed'), 0)::bigint,
         coalesce(sum(s.total) filter (where s.status = 'completed'), 0)::bigint,
         coalesce(sum(s.cash_amount) filter (where s.status = 'completed'), 0)::bigint,
         coalesce(sum(s.card_amount) filter (where s.status = 'completed'), 0)::bigint,
         count(s.id) filter (where s.status = 'voided')::int,
         coalesce(sum(s.total) filter (where s.status = 'voided'), 0)::bigint
    from d left join s on s.day = d.day
   group by d.day order by d.day;
end $$;

drop function if exists public.top_products(date, date, text, int);
create function public.top_products(p_from date, p_to date, p_tz text, p_limit int default 10, p_event uuid default null)
returns table (product_id uuid, name text, category text, qty int, revenue bigint)
language plpgsql stable security definer set search_path = '' as $$
declare v_event uuid := coalesce(p_event, public.current_event_id());
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  return query
  select i.product_id, max(i.name), max(i.category), sum(i.qty)::int, sum(i.line_total)::bigint
    from public.sale_items i join public.sales s on s.id = i.sale_id
   where s.status = 'completed' and s.event_id = v_event
     and public.sale_time(s) >= (p_from::timestamp at time zone p_tz)
     and public.sale_time(s) <  ((p_to + 1)::timestamp at time zone p_tz)
   group by i.product_id
   order by 4 desc, 5 desc
   limit p_limit;
end $$;

drop function if exists public.expected_cash(date, text);
create function public.expected_cash(p_day date, p_tz text, p_event uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_event uuid := coalesce(p_event, public.current_event_id()); v_float bigint; v_cash bigint; v_n int;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  select opening_float into v_float from public.events where id = v_event;
  select coalesce(sum(cash_amount), 0), count(*) filter (where cash_amount > 0) into v_cash, v_n
    from public.sales s
   where s.status = 'completed' and s.event_id = v_event
     and public.sale_time(s) >= (p_day::timestamp at time zone p_tz)
     and public.sale_time(s) <  ((p_day + 1)::timestamp at time zone p_tz);
  return jsonb_build_object('day', p_day, 'opening_float', coalesce(v_float, 0), 'cash_sales', v_cash,
                            'cash_invoices', v_n, 'expected', coalesce(v_float, 0) + v_cash);
end $$;

create or replace function public.record_cash_count(p_day date, p_tz text, p_counted bigint, p_notes text default null)
returns public.cash_counts
language plpgsql security definer set search_path = '' as $$
declare v_exp jsonb; v_row public.cash_counts; v_event uuid;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  v_event := public.require_open_event();
  if p_counted is null or p_counted < 0 then raise exception 'INVALID_INPUT: counted cash must be 0 or more'; end if;
  v_exp := public.expected_cash(p_day, p_tz, v_event);
  insert into public.cash_counts (event_id, day, tz, opening_float, expected_cash, counted_cash, notes, counted_by, counted_by_name)
  values (v_event, p_day, p_tz, (v_exp ->> 'opening_float')::bigint, (v_exp ->> 'expected')::bigint, p_counted,
          nullif(trim(p_notes), ''), auth.uid(), (select full_name from public.profiles where id = auth.uid()))
  returning * into v_row;
  perform public.write_audit('cash.count', 'cash_count', v_row.id::text,
    jsonb_build_object('day', p_day, 'expected', v_row.expected_cash, 'counted', p_counted, 'difference', v_row.difference));
  return v_row;
end $$;

drop function if exists public.cashier_summary(date, text);
create function public.cashier_summary(p_day date, p_tz text, p_event uuid default null)
returns table (cashier_id uuid, cashier_name text, invoices int, items int, total bigint, cash bigint, card bigint,
               voided_invoices int, floats bigint, collected bigint, outstanding bigint, last_collection_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_event uuid := coalesce(p_event, public.current_event_id());
  v_from timestamptz := (p_day::timestamp at time zone p_tz);
  v_to   timestamptz := ((p_day + 1)::timestamp at time zone p_tz);
begin
  if not public.is_staff() then raise exception 'NOT_AUTHORIZED: please log in' using errcode = '42501'; end if;
  return query
  with s as (
    select x.* from public.sales x
     where x.event_id = v_event and public.sale_time(x) >= v_from and public.sale_time(x) < v_to
  ),
  e as (select * from public.cashier_cash_entries where day = p_day and event_id = v_event),
  people as (
    select distinct s.cashier_id as id from s
    union select distinct e.cashier_id from e
    union select pr.id from public.profiles pr
           where pr.active and pr.role = 'cashier'
             and exists (select 1 from public.events ev where ev.id = v_event and ev.status = 'open')
  )
  select p.id,
         coalesce(pr.full_name, (select max(s2.cashier_name) from s s2 where s2.cashier_id = p.id)),
         (select count(*) from s where s.cashier_id = p.id and s.status = 'completed')::int,
         (select coalesce(sum(s.items_count), 0) from s where s.cashier_id = p.id and s.status = 'completed')::int,
         (select coalesce(sum(s.total), 0) from s where s.cashier_id = p.id and s.status = 'completed')::bigint,
         (select coalesce(sum(s.cash_amount), 0) from s where s.cashier_id = p.id and s.status = 'completed')::bigint,
         (select coalesce(sum(s.card_amount), 0) from s where s.cashier_id = p.id and s.status = 'completed')::bigint,
         (select count(*) from s where s.cashier_id = p.id and s.status = 'voided')::int,
         (select coalesce(sum(e.amount), 0) from e where e.cashier_id = p.id and e.type = 'float')::bigint,
         (select coalesce(sum(e.amount), 0) from e where e.cashier_id = p.id and e.type = 'collection')::bigint,
         ((select coalesce(sum(e.amount), 0) from e where e.cashier_id = p.id and e.type = 'float')
          + (select coalesce(sum(s.cash_amount), 0) from s where s.cashier_id = p.id and s.status = 'completed')
          - (select coalesce(sum(e.amount), 0) from e where e.cashier_id = p.id and e.type = 'collection'))::bigint,
         (select max(e.created_at) from e where e.cashier_id = p.id and e.type = 'collection')
    from people p left join public.profiles pr on pr.id = p.id
   where public.is_admin() or p.id = auth.uid()
   order by 2;
end $$;

create or replace function public.record_cashier_cash(
  p_cashier uuid, p_day date, p_tz text, p_type text, p_amount bigint, p_notes text default null
) returns public.cashier_cash_entries
language plpgsql security definer set search_path = '' as $$
declare v_row public.cashier_cash_entries; v_name text; v_expected bigint; v_event uuid;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can record cash' using errcode = '42501'; end if;
  v_event := public.require_open_event();
  if p_type not in ('float', 'collection') then raise exception 'INVALID_INPUT: type must be float or collection'; end if;
  if p_amount is null or p_amount < 0 then raise exception 'INVALID_INPUT: amount must be 0 or more'; end if;
  select full_name into v_name from public.profiles where id = p_cashier;
  if v_name is null then raise exception 'INVALID_INPUT: unknown cashier'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_cashier::text || p_day::text, 0));
  if p_type = 'collection' then
    select c.outstanding into v_expected from public.cashier_summary(p_day, p_tz, v_event) c where c.cashier_id = p_cashier;
    v_expected := coalesce(v_expected, 0);
  end if;
  insert into public.cashier_cash_entries (event_id, cashier_id, cashier_name, day, tz, type, amount, expected, difference, notes, recorded_by_name)
  values (v_event, p_cashier, v_name, p_day, p_tz, p_type, p_amount, v_expected,
          case when p_type = 'collection' then p_amount - v_expected end,
          nullif(trim(p_notes), ''), (select full_name from public.profiles where id = auth.uid()))
  returning * into v_row;
  perform public.write_audit('cash.' || p_type, 'cashier', p_cashier::text,
    jsonb_build_object('cashier', v_name, 'day', p_day, 'amount', p_amount, 'expected', v_expected, 'difference', v_row.difference));
  return v_row;
end $$;

-- ---------- grants ----------
revoke execute on function public.current_event_id() from public, anon;
revoke execute on function public.require_open_event() from public, anon, authenticated;
revoke execute on function public.open_event(text, date, int, bigint, uuid) from public, anon;
revoke execute on function public.update_event(uuid, text, date, int, bigint) from public, anon;
revoke execute on function public.close_event_checks(uuid) from public, anon;
revoke execute on function public.close_event(uuid) from public, anon;
revoke execute on function public.daily_summary(date, date, text, uuid) from public, anon;
revoke execute on function public.top_products(date, date, text, int, uuid) from public, anon;
revoke execute on function public.expected_cash(date, text, uuid) from public, anon;
revoke execute on function public.cashier_summary(date, text, uuid) from public, anon;
grant execute on function public.current_event_id() to authenticated;
grant execute on function public.open_event(text, date, int, bigint, uuid) to authenticated;
grant execute on function public.update_event(uuid, text, date, int, bigint) to authenticated;
grant execute on function public.close_event_checks(uuid) to authenticated;
grant execute on function public.close_event(uuid) to authenticated;
grant execute on function public.daily_summary(date, date, text, uuid) to authenticated;
grant execute on function public.top_products(date, date, text, int, uuid) to authenticated;
grant execute on function public.expected_cash(date, text, uuid) to authenticated;
grant execute on function public.cashier_summary(date, text, uuid) to authenticated;
