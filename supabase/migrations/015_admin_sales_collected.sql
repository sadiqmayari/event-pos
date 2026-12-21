-- =========================================================
-- Event POS — 015: sales made by an admin are already collected
-- The admin sells at the main table, so the cash is already there:
-- their cash invoices are stamped "cash received" the moment they are
-- created (also when an offline sale syncs later) and never wait on
-- the Collect cash screen.
-- =========================================================

create or replace function public.sales_admin_collected() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.cash_amount > 0 and new.cash_received_at is null
     and exists (select 1 from public.profiles where id = new.cashier_id and role = 'admin') then
    new.cash_received_at := coalesce(new.client_created_at, new.created_at, now());
    new.cash_received_by := new.cashier_id;
    new.cash_received_by_name := new.cashier_name;
  end if;
  return new;
end $$;

drop trigger if exists sales_admin_collected on public.sales;
create trigger sales_admin_collected before insert on public.sales
  for each row execute function public.sales_admin_collected();

-- admin sales of the open event that are still waiting: mark them collected too
update public.sales s
   set cash_received_at = coalesce(s.client_created_at, s.created_at),
       cash_received_by = s.cashier_id,
       cash_received_by_name = s.cashier_name
 where s.event_id = public.current_event_id()
   and s.status = 'completed' and s.cash_amount > 0 and s.cash_received_at is null
   and exists (select 1 from public.profiles p where p.id = s.cashier_id and p.role = 'admin');

revoke execute on function public.sales_admin_collected() from public, anon, authenticated;
