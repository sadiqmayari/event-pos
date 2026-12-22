-- 018: best sellers of an event for the Sell screen's quick-pick row.
-- Cashiers can only read their own sales (009), so this summary runs as definer and returns
-- only product ids and quantities (no amounts, no cashier details).

create or replace function public.top_sellers(p_event uuid, p_limit int default 6)
returns table (product_id uuid, qty bigint)
language sql
stable
security definer
set search_path = public
as $$
  select si.product_id, sum(si.qty)::bigint as qty
  from public.sale_items si
  join public.sales s on s.id = si.sale_id
  where (select public.is_staff())
    and s.event_id = p_event
    and s.status = 'completed'
  group by si.product_id
  order by sum(si.qty) desc, si.product_id
  limit least(greatest(coalesce(p_limit, 6), 1), 24)
$$;

revoke all on function public.top_sellers(uuid, int) from public, anon;
grant execute on function public.top_sellers(uuid, int) to authenticated;
