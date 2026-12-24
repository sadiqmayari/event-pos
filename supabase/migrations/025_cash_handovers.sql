-- =====================================================================
-- Event POS - 025: cash handed over, and the drawer carried to the next day
--
--   * cash_handovers: cash taken out of the main table's drawer and who took it
--   * a day's difference = counted + already handed over - expected, so handing
--     cash over is never a shortage; the latest count of a day is the one that counts
--   * left in the drawer = expected - handed over + the counted difference;
--     it is the next day's opening cash. The event's opening cash is for day 1 only.
-- Events closed before 024 (cash_by_invoice = false) keep their old figures.
-- Run after 024. Safe to run again.
-- =====================================================================

create table if not exists public.cash_handovers (
  id                 uuid primary key,            -- made on the device: a retry never records it twice
  event_id           uuid not null references public.events (id),
  day                date not null,
  amount             bigint not null check (amount > 0),
  paid_to            text not null check (length(trim(paid_to)) > 0),
  notes              text,
  recorded_by        uuid references public.profiles (id),
  recorded_by_name   text,
  created_at         timestamptz not null default now(),
  cancelled_at       timestamptz,
  cancelled_by_name  text,
  cancel_reason      text
);
create index if not exists cash_handovers_event_idx on public.cash_handovers (event_id, day);
alter table public.cash_handovers enable row level security;
revoke all on public.cash_handovers from anon, authenticated;
grant select on public.cash_handovers to authenticated;
drop policy if exists cash_handovers_select on public.cash_handovers;
create policy cash_handovers_select on public.cash_handovers for select to authenticated using ((select public.is_admin()));

-- cash already handed over that day when the count was saved (expected_cash is after taking it off)
alter table public.cash_counts add column if not exists handed_over bigint not null default 0;

create or replace function public.expected_cash(p_day date, p_tz text, p_event uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_event uuid := coalesce(p_event, public.current_event_id());
  v_from timestamptz := (p_day::timestamp at time zone p_tz);
  v_to timestamptz := ((p_day + 1)::timestamp at time zone p_tz);
  v_inv boolean; v_float bigint; v_open bigint; v_cash bigint; v_n int; v_refunds bigint; v_floats bigint := 0;
  v_wait bigint := 0; v_wait_n int := 0; v_handed bigint := 0; v_expected bigint; v_count public.cash_counts;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  select opening_float, cash_by_invoice into v_float, v_inv from public.events where id = v_event;
  v_float := coalesce(v_float, 0); v_inv := coalesce(v_inv, true); v_open := v_float;

  select coalesce(sum(r.total), 0) into v_refunds from public.sale_returns r
   where r.event_id = v_event and r.refund_method = 'cash' and r.created_at >= v_from and r.created_at < v_to;

  if not v_inv then  -- the older way: every cash sale of the day, same opening cash every day
    select coalesce(sum(cash_amount), 0), count(*) filter (where cash_amount > 0) into v_cash, v_n from public.sales s
     where s.status = 'completed' and s.event_id = v_event and public.sale_time(s) >= v_from and public.sale_time(s) < v_to;
    return jsonb_build_object('day', p_day, 'opening_float', v_open, 'cash_sales', v_cash, 'cash_invoices', v_n, 'cash_refunds', v_refunds,
                              'expected', v_open + v_cash - v_refunds);
  end if;

  -- what was left in the drawer after all earlier days
  v_open := v_float
    + (select coalesce(sum(s.cash_amount), 0) from public.sales s
        where s.event_id = v_event and s.status = 'completed' and s.cash_amount > 0 and s.cash_received_at < v_from)
    - (select coalesce(sum(r.total), 0) from public.sale_returns r where r.event_id = v_event and r.refund_method = 'cash' and r.created_at < v_from)
    - (select coalesce(sum(case e.type when 'float' then e.amount when 'float_return' then -e.amount end), 0)
         from public.cashier_cash_entries e where e.event_id = v_event and e.created_at < v_from)
    - (select coalesce(sum(h.amount), 0) from public.cash_handovers h where h.event_id = v_event and h.day < p_day and h.cancelled_at is null)
    + (select coalesce(sum(d.difference), 0) from (
         select distinct on (c.day) c.difference from public.cash_counts c where c.event_id = v_event and c.day < p_day order by c.day, c.id desc) d);

  -- cash marked received on this day, whichever day the sale was made
  select coalesce(sum(cash_amount), 0), count(*) into v_cash, v_n from public.sales s
   where s.status = 'completed' and s.event_id = v_event and s.cash_amount > 0 and s.cash_received_at >= v_from and s.cash_received_at < v_to;
  -- sold up to this day and still with the cashiers: shown, not counted
  select coalesce(sum(cash_amount), 0), count(*) into v_wait, v_wait_n from public.sales s
   where s.status = 'completed' and s.event_id = v_event and s.cash_amount > 0 and s.cash_received_at is null and public.sale_time(s) < v_to;
  -- floats leave the main table and come back to it
  select coalesce(sum(case e.type when 'float' then e.amount when 'float_return' then -e.amount end), 0) into v_floats
    from public.cashier_cash_entries e where e.event_id = v_event and e.created_at >= v_from and e.created_at < v_to;
  select coalesce(sum(h.amount), 0) into v_handed from public.cash_handovers h where h.event_id = v_event and h.day = p_day and h.cancelled_at is null;
  select * into v_count from public.cash_counts c where c.event_id = v_event and c.day = p_day order by c.id desc limit 1;

  v_expected := v_open + v_cash - v_refunds - v_floats;  -- before anything was handed over
  return jsonb_build_object('day', p_day, 'opening_float', v_open, 'carried', v_open <> v_float,
    'cash_sales', v_cash, 'cash_invoices', v_n, 'cash_refunds', v_refunds, 'floats_out', v_floats,
    'waiting', v_wait, 'waiting_invoices', v_wait_n, 'expected', v_expected, 'handed_over', v_handed,
    'left', v_expected - v_handed + coalesce(v_count.difference, 0),
    'count', case when v_count.id is not null then jsonb_build_object(
      'counted', v_count.counted_cash, 'difference', v_count.difference, 'at', v_count.created_at, 'by', v_count.counted_by_name, 'notes', v_count.notes,
      -- what happened after the count
      'handed_since', v_handed - v_count.handed_over,
      'moved_since', (v_expected - v_handed) - v_count.expected_cash + (v_handed - v_count.handed_over)) end);
end $$;

create or replace function public.record_cash_count(p_day date, p_tz text, p_counted bigint, p_notes text default null)
returns public.cash_counts
language plpgsql security definer set search_path = '' as $$
declare v_exp jsonb; v_row public.cash_counts; v_event uuid; v_handed bigint;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: admins only' using errcode = '42501'; end if;
  v_event := public.require_open_event();
  if p_counted is null or p_counted < 0 then raise exception 'INVALID_INPUT: counted cash must be 0 or more'; end if;
  perform pg_advisory_xact_lock(hashtextextended('drawer' || v_event::text, 0));
  v_exp := public.expected_cash(p_day, p_tz, v_event);
  v_handed := coalesce((v_exp ->> 'handed_over')::bigint, 0);
  insert into public.cash_counts (event_id, day, tz, opening_float, expected_cash, counted_cash, handed_over, notes, counted_by, counted_by_name)
  values (v_event, p_day, p_tz, (v_exp ->> 'opening_float')::bigint, (v_exp ->> 'expected')::bigint - v_handed, p_counted, v_handed,
          nullif(trim(p_notes), ''), auth.uid(), (select full_name from public.profiles where id = auth.uid()))
  returning * into v_row;
  perform public.write_audit('cash.count', 'cash_count', v_row.id::text,
    jsonb_build_object('day', p_day, 'expected', v_exp -> 'expected', 'handed_over', v_handed, 'counted', p_counted, 'difference', v_row.difference));
  return v_row;
end $$;

create or replace function public.record_cash_handover(p_id uuid, p_day date, p_tz text, p_amount bigint, p_to text, p_notes text default null)
returns public.cash_handovers
language plpgsql security definer set search_path = '' as $$
declare v public.cash_handovers; v_event uuid; v_today date := (now() at time zone p_tz)::date; v_left bigint;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can hand over cash' using errcode = '42501'; end if;
  v_event := public.require_open_event();
  if p_id is null or p_day is null or p_day > v_today then raise exception 'INVALID_INPUT: choose today or an earlier day'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'INVALID_INPUT: enter the amount handed over'; end if;
  if coalesce(trim(p_to), '') = '' then raise exception 'INVALID_INPUT: enter who took the cash'; end if;
  perform pg_advisory_xact_lock(hashtextextended('drawer' || v_event::text, 0));
  select * into v from public.cash_handovers where id = p_id;
  if v.id is not null then return v; end if;
  -- it must have been there that day, and still not be needed for what left the drawer since
  v_left := least((public.expected_cash(p_day, p_tz, v_event) ->> 'left')::bigint, (public.expected_cash(v_today, p_tz, v_event) ->> 'left')::bigint);
  if p_amount > v_left then
    raise exception 'NOT_ENOUGH: by the records only Rs % is in the drawer. If there is more, save a cash count first.', greatest(v_left, 0);
  end if;
  insert into public.cash_handovers (id, event_id, day, amount, paid_to, notes, recorded_by, recorded_by_name)
  values (p_id, v_event, p_day, p_amount, left(trim(p_to), 80), nullif(left(trim(coalesce(p_notes, '')), 200), ''), auth.uid(),
          (select full_name from public.profiles where id = auth.uid())) returning * into v;
  perform public.write_audit('cash.paid_out', 'cash_handover', v.id::text, jsonb_build_object('day', p_day, 'amount', p_amount, 'to', v.paid_to, 'notes', v.notes));
  return v;
end $$;

create or replace function public.cancel_cash_handover(p_id uuid, p_reason text) returns public.cash_handovers
language plpgsql security definer set search_path = '' as $$
declare v public.cash_handovers;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can cancel a hand-over' using errcode = '42501'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'REASON_REQUIRED: please give a reason'; end if;
  select * into v from public.cash_handovers where id = p_id for update;
  if v.id is null then raise exception 'NOT_FOUND: hand-over not found'; end if;
  if v.event_id is distinct from public.current_event_id() then raise exception 'EVENT_CLOSED: cash of a closed event cannot change'; end if;
  if v.cancelled_at is not null then return v; end if;
  update public.cash_handovers set cancelled_at = now(), cancel_reason = left(trim(p_reason), 200),
         cancelled_by_name = (select full_name from public.profiles where id = auth.uid()) where id = p_id returning * into v;
  perform public.write_audit('cash.paid_out_cancelled', 'cash_handover', p_id::text, jsonb_build_object('day', v.day, 'amount', v.amount, 'to', v.paid_to, 'reason', v.cancel_reason));
  return v;
end $$;

revoke execute on function public.record_cash_handover(uuid, date, text, bigint, text, text), public.cancel_cash_handover(uuid, text) from public, anon;
grant execute on function public.record_cash_handover(uuid, date, text, bigint, text, text), public.cancel_cash_handover(uuid, text) to authenticated;
