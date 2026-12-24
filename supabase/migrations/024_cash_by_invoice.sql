-- =====================================================================
-- Event POS - 024: one way to collect cash
--
-- Cash was tracked twice: invoices marked received at the Collect cash desk,
-- and lump sums typed in Reports. Now the desk's marks are the only record:
--   * end-of-day count: opening + cash RECEIVED that day - cash refunds
--     - floats out. Cash still with cashiers is shown but not counted.
--   * cash by cashier: collected = invoices marked received;
--     still to collect = cash not marked yet + float not given back
--   * closing an event uses the same numbers
--   * new: a float can be given back (type 'float_return')
-- Events that are already closed keep their old figures (cash_by_invoice = false).
-- Run after 023. Safe to run again.
-- =====================================================================

alter table public.events add column if not exists cash_by_invoice boolean;
do $$
begin
  -- first run only: lump sums already typed for the open event would stop counting, so stop and look
  if exists (select 1 from public.cashier_cash_entries e join public.events ev on ev.id = e.event_id
              where ev.status = 'open' and ev.cash_by_invoice is null and e.type = 'collection') then
    raise exception 'The open event has lump-sum collections. Mark those invoices as received first, then ask before continuing.';
  end if;
end $$;
update public.events set cash_by_invoice = (status = 'open') where cash_by_invoice is null;
alter table public.events alter column cash_by_invoice set default true, alter column cash_by_invoice set not null;

alter table public.cashier_cash_entries drop constraint if exists cashier_cash_entries_type_check;
alter table public.cashier_cash_entries add constraint cashier_cash_entries_type_check check (type in ('float', 'collection', 'float_return'));

create or replace function public.cashier_summary(p_day date, p_tz text, p_event uuid default null)
returns table (cashier_id uuid, cashier_name text, invoices int, items int, total bigint, cash bigint, card bigint,
               voided_invoices int, floats bigint, collected bigint, outstanding bigint, last_collection_at timestamptz, qr bigint)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_event uuid := coalesce(p_event, public.current_event_id());
  v_from timestamptz := (p_day::timestamp at time zone p_tz);
  v_to   timestamptz := ((p_day + 1)::timestamp at time zone p_tz);
  v_inv  boolean := coalesce((select ev.cash_by_invoice from public.events ev where ev.id = v_event), true);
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
         m.float_left, m.collected,
         (m.float_left + (select coalesce(sum(s.cash_amount), 0) from s where s.cashier_id = p.id and s.status = 'completed') - m.collected)::bigint,
         case when v_inv then (select max(s.cash_received_at) from s where s.cashier_id = p.id and s.status = 'completed' and s.cash_amount > 0)
              else (select max(e.created_at) from e where e.cashier_id = p.id and e.type = 'collection') end,
         (select coalesce(sum(s.qr_amount), 0) from s where s.cashier_id = p.id and s.status = 'completed')::bigint
    from people p left join public.profiles pr on pr.id = p.id
    cross join lateral (select
      -- float still with the cashier
      (select coalesce(sum(case e.type when 'float' then e.amount when 'float_return' then -e.amount end), 0) from e where e.cashier_id = p.id)::bigint as float_left,
      case when v_inv then (select coalesce(sum(s.cash_amount), 0) from s where s.cashier_id = p.id and s.status = 'completed' and s.cash_received_at is not null)
           else (select coalesce(sum(e.amount), 0) from e where e.cashier_id = p.id and e.type = 'collection') end::bigint as collected) m
   where public.is_admin() or p.id = auth.uid()
   order by 2;
end $$;

create or replace function public.expected_cash(p_day date, p_tz text, p_event uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_event uuid := coalesce(p_event, public.current_event_id()); v_float bigint; v_cash bigint; v_n int; v_refunds bigint;
  v_inv boolean; v_floats bigint := 0; v_wait bigint := 0; v_wait_n int := 0;
  v_from timestamptz := (p_day::timestamp at time zone p_tz);
  v_to timestamptz := ((p_day + 1)::timestamp at time zone p_tz);
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  select opening_float, cash_by_invoice into v_float, v_inv from public.events where id = v_event;
  if coalesce(v_inv, true) then
    -- cash marked received on this day, whichever day the sale was made
    select coalesce(sum(cash_amount), 0), count(*) into v_cash, v_n from public.sales s
     where s.status = 'completed' and s.event_id = v_event and s.cash_amount > 0 and s.cash_received_at >= v_from and s.cash_received_at < v_to;
    -- sold up to this day and still with the cashiers: shown, not counted
    select coalesce(sum(cash_amount), 0), count(*) into v_wait, v_wait_n from public.sales s
     where s.status = 'completed' and s.event_id = v_event and s.cash_amount > 0 and s.cash_received_at is null and public.sale_time(s) < v_to;
    -- floats leave the main table and come back to it
    select coalesce(sum(case e.type when 'float' then e.amount when 'float_return' then -e.amount end), 0) into v_floats
      from public.cashier_cash_entries e where e.event_id = v_event and e.created_at >= v_from and e.created_at < v_to;
  else
    select coalesce(sum(cash_amount), 0), count(*) filter (where cash_amount > 0) into v_cash, v_n from public.sales s
     where s.status = 'completed' and s.event_id = v_event and public.sale_time(s) >= v_from and public.sale_time(s) < v_to;
  end if;
  -- cash refunds are paid from the main table
  select coalesce(sum(total), 0) into v_refunds from public.sale_returns r
   where r.event_id = v_event and r.refund_method = 'cash'
     and r.created_at >= v_from and r.created_at < v_to;
  return jsonb_build_object('day', p_day, 'opening_float', coalesce(v_float, 0), 'cash_sales', v_cash,
                            'cash_invoices', v_n, 'cash_refunds', v_refunds,
                            'floats_out', v_floats, 'waiting', v_wait, 'waiting_invoices', v_wait_n,
                            'expected', coalesce(v_float, 0) + v_cash - v_refunds - v_floats);
end $$;

create or replace function public.record_cashier_cash(
  p_cashier uuid, p_day date, p_tz text, p_type text, p_amount bigint, p_notes text default null
) returns public.cashier_cash_entries
language plpgsql security definer set search_path = '' as $$
declare v_row public.cashier_cash_entries; v_name text; v_expected bigint; v_event uuid;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can record cash' using errcode = '42501'; end if;
  v_event := public.require_open_event();
  if p_type is null or p_type not in ('float', 'float_return', 'collection') then raise exception 'INVALID_INPUT: type must be float, float_return or collection'; end if;
  if p_type = 'collection' and (select cash_by_invoice from public.events where id = v_event) then
    raise exception 'USE_COLLECT_SCREEN: mark the invoices as received on the Collect cash screen instead';
  end if;
  if p_amount is null or p_amount < 0 then raise exception 'INVALID_INPUT: amount must be 0 or more'; end if;
  select full_name into v_name from public.profiles where id = p_cashier;
  if v_name is null then raise exception 'INVALID_INPUT: unknown cashier'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_cashier::text || p_day::text, 0));
  if p_type = 'collection' then
    select c.outstanding into v_expected from public.cashier_summary(p_day, p_tz, v_event) c where c.cashier_id = p_cashier;
    v_expected := coalesce(v_expected, 0);
  end if;
  if p_type = 'float_return' then
    select c.floats into v_expected from public.cashier_summary(p_day, p_tz, v_event) c where c.cashier_id = p_cashier;
    if p_amount = 0 or p_amount > coalesce(v_expected, 0) then
      raise exception 'INVALID_INPUT: % has Rs % of float to give back', v_name, coalesce(v_expected, 0);
    end if;
    v_expected := null;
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

create or replace function public.close_event_checks(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_cash jsonb; v_jobs int; v_sales int; v_total bigint; v_units int; v_over int;
  v_inv boolean := coalesce((select cash_by_invoice from public.events where id = p_id), true);
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(x order by x ->> 'cashier'), '[]'::jsonb) into v_cash from (
    select jsonb_build_object('cashier', pr.full_name, 'outstanding',
             coalesce((select sum(case e.type when 'float' then e.amount when 'float_return' then -e.amount end)
                         from public.cashier_cash_entries e where e.event_id = p_id and e.cashier_id = pr.id), 0)
           + coalesce((select sum(cash_amount) from public.sales s where s.event_id = p_id and s.cashier_id = pr.id and s.status = 'completed'
                         and (not v_inv or s.cash_received_at is null)), 0)
           - case when v_inv then 0 else coalesce((select sum(amount) from public.cashier_cash_entries e where e.event_id = p_id and e.cashier_id = pr.id and e.type = 'collection'), 0) end) as x
      from public.profiles pr
  ) t where (x ->> 'outstanding')::bigint <> 0;
  select count(*) into v_jobs from public.print_jobs j join public.sales s on s.id = j.sale_id
   where s.event_id = p_id and j.status in ('queued', 'printing');
  select count(*), coalesce(sum(total), 0) into v_sales, v_total from public.sales where event_id = p_id and status = 'completed';
  select coalesce(sum(greatest(stock_qty, 0)), 0), coalesce(sum(greatest(-stock_qty, 0)), 0) into v_units, v_over from public.products where event_id = p_id;
  return jsonb_build_object('cash_outstanding', v_cash, 'print_jobs_pending', v_jobs, 'invoices', v_sales, 'total', v_total,
                            'stock_units_left', v_units, 'stock_units_oversold', v_over);
end $$;
