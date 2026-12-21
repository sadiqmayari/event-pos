-- =========================================================
-- Event POS — 013: copy products (and bundles) from a past event
-- into the open event at any time, not only when starting it.
-- Stock starts at 0. Products already in the open event (same SKU,
-- or same name when there is no SKU) are skipped, so it is safe to
-- press twice.
-- =========================================================

create or replace function public.copy_catalog_from(p_from uuid, p_with_bundles boolean default true)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_to uuid; v_products int := 0; v_skipped int := 0; v_bundles int := 0;
  b record; v_new uuid; v_need int; v_got int;
begin
  if not public.is_admin() then raise exception 'NOT_AUTHORIZED: only admins can copy products' using errcode = '42501'; end if;
  v_to := public.require_open_event();
  if p_from is null or not exists (select 1 from public.events where id = p_from) then
    raise exception 'INVALID_INPUT: choose an event to copy from';
  end if;
  if p_from = v_to then raise exception 'INVALID_INPUT: choose a different event to copy from'; end if;

  with src as (
    select o.* from public.products o
     where o.event_id = p_from
       and not exists (
         select 1 from public.products n
          where n.event_id = v_to
            and ((o.sku is not null and n.sku = o.sku)
              or (o.sku is null and n.sku is null and lower(n.name) = lower(o.name))))
  ), ins as (
    insert into public.products (event_id, name, sku, category, price, stock_qty, low_stock_threshold, active)
    select v_to, name, sku, category, price, 0, low_stock_threshold, active from src
    returning 1
  )
  select count(*) into v_products from ins;
  select count(*) - v_products into v_skipped from public.products where event_id = p_from;

  if coalesce(p_with_bundles, true) then
    for b in select * from public.bundles o
              where o.event_id = p_from
                and not exists (select 1 from public.bundles n where n.event_id = v_to
                                  and (lower(n.name) = lower(o.name) or (o.sku is not null and n.sku = o.sku)))
    loop
      -- copy only when every product of the bundle exists in the open event
      select count(*) into v_need from public.bundle_items where bundle_id = b.id;
      select count(*) into v_got
        from public.bundle_items bi
        join public.products op on op.id = bi.product_id
        join public.products np on np.event_id = v_to
          and ((op.sku is not null and np.sku = op.sku) or (op.sku is null and np.sku is null and lower(np.name) = lower(op.name)))
       where bi.bundle_id = b.id;
      continue when v_need = 0 or v_got <> v_need;
      insert into public.bundles (event_id, name, sku, price, active) values (v_to, b.name, b.sku, b.price, b.active)
      returning id into v_new;
      insert into public.bundle_items (bundle_id, product_id, qty)
      select v_new, np.id, bi.qty
        from public.bundle_items bi
        join public.products op on op.id = bi.product_id
        join public.products np on np.event_id = v_to
          and ((op.sku is not null and np.sku = op.sku) or (op.sku is null and np.sku is null and lower(np.name) = lower(op.name)))
       where bi.bundle_id = b.id
      on conflict do nothing;
      v_bundles := v_bundles + 1;
    end loop;
  end if;

  perform public.write_audit('product.copy', 'event', v_to::text,
    jsonb_build_object('from', p_from, 'products', v_products, 'skipped', v_skipped, 'bundles', v_bundles));
  return jsonb_build_object('products', v_products, 'skipped', v_skipped, 'bundles', v_bundles);
end $$;

revoke execute on function public.copy_catalog_from(uuid, boolean) from public, anon;
grant execute on function public.copy_catalog_from(uuid, boolean) to authenticated;
