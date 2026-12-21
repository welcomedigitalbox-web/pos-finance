-- Naming an online line once, so its cost follows for ever after
--
-- Online orders are typed by hand with no barcode, because the online
-- warehouse has not been stocked properly yet. So fin_cost_online_order,
-- which matches msgr_order_items.barcode to products.sku, finds nothing and
-- no online sale carries a cost: every one of them reads as 100% margin.
--
-- Guessing from the description would be worse than nothing - a wrong cost
-- is harder to spot than a missing one. Instead each distinct description is
-- named once by a person, and from then on every order using that wording is
-- costed automatically, old ones included.
--
-- Until a line is named it stays in fin_online_cost_gaps, and the order it
-- belongs to is not costed at all - a half-costed order understates COGS
-- quietly, which is the failure this is here to avoid.

-- ---------------------------------------------------------------------
-- 1. The map
-- ---------------------------------------------------------------------

create table if not exists public.fin_online_item_map (
  id           uuid primary key default gen_random_uuid(),
  description  text not null,
  product_id   uuid not null references public.products(id) on delete cascade,
  variant_id   uuid references public.product_variants(id) on delete set null,
  confirmed_by text,
  created_at   timestamptz not null default now()
);

create unique index if not exists fin_online_item_map_desc_idx
  on public.fin_online_item_map (lower(btrim(description)));

alter table public.fin_online_item_map enable row level security;

drop policy if exists "read fin_online_item_map" on public.fin_online_item_map;
create policy "read fin_online_item_map" on public.fin_online_item_map
  for select to authenticated using (public.is_finance());

drop policy if exists "finance write fin_online_item_map" on public.fin_online_item_map;
create policy "finance write fin_online_item_map" on public.fin_online_item_map
  for all to authenticated using (public.is_finance()) with check (public.is_finance());

grant select, insert, update, delete on public.fin_online_item_map to authenticated;

-- ---------------------------------------------------------------------
-- 2. Resolving one line
-- ---------------------------------------------------------------------

create or replace function public.fin_online_item_product(
  p_barcode     text,
  p_description text
)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    -- what a person confirmed wins
    (select m.product_id from public.fin_online_item_map m
      where lower(btrim(m.description)) = lower(btrim(coalesce(p_description, '')))),
    -- otherwise the barcode, when the team typed one
    (select p.id from public.products p
      where nullif(btrim(coalesce(p_barcode, '')), '') is not null
        and lower(p.sku) = lower(btrim(p_barcode))
      limit 1)
  );
$$;

grant execute on function public.fin_online_item_product(text, text) to authenticated;

-- ---------------------------------------------------------------------
-- 3. Cost an order only when every line is known
-- ---------------------------------------------------------------------

create or replace function public.fin_cost_online_order(p_order_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  o         record;
  v_cost    numeric;
  v_store   text;
  v_unknown integer;
begin
  select * into o from public.msgr_orders where id = p_order_id;
  if not found then return null; end if;

  select count(*) into v_unknown
    from public.msgr_order_items i
   where i.order_id = o.id
     and coalesce(i.qty, 0) > 0
     and public.fin_online_item_product(i.barcode, i.description) is null;

  if v_unknown > 0 then
    return null;                       -- shows in fin_online_cost_gaps
  end if;

  v_store := public.fin_shop_store(o.shop_id);

  select sum(round(public.item_cost(
                     public.fin_online_item_product(i.barcode, i.description), null) * i.qty, 2))
    into v_cost
    from public.msgr_order_items i
   where i.order_id = o.id and coalesce(i.qty, 0) > 0;

  return public.fin_post_cogs(
    'msgr_order_cogs', o.id, v_store,
    coalesce(o.order_date, current_date), v_cost,
    'Cost · online order #' || coalesce(o.order_no::text, ''));
end;
$$;

grant execute on function public.fin_cost_online_order(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 4. What still needs naming, busiest first
-- ---------------------------------------------------------------------

drop view if exists public.fin_online_item_suggestions;
drop view if exists public.fin_online_cost_gaps;
create view public.fin_online_cost_gaps as
select lower(btrim(i.description))        as description,
       count(*)                           as lines,
       count(distinct i.order_id)         as orders,
       sum(i.qty)                         as total_qty,
       sum(i.line_total)                  as total_sold,
       max(i.barcode)                     as last_barcode
from public.msgr_orders o
join public.msgr_order_items i on i.order_id = o.id
where coalesce(o.status, '') not in ('pending', 'cancelled', 'void')
  and coalesce(i.qty, 0) > 0
  and public.fin_online_item_product(i.barcode, i.description) is null
group by lower(btrim(i.description))
order by sum(i.line_total) desc nulls last;

grant select on public.fin_online_cost_gaps to authenticated;

-- A starting point for whoever does the naming: the closest product by name.
-- A suggestion only - nothing is costed from it until it is confirmed.
create view public.fin_online_item_suggestions as
select g.description,
       g.orders,
       g.total_sold,
       p.id   as suggested_product_id,
       p.sku  as suggested_sku,
       p.name as suggested_name
from public.fin_online_cost_gaps g
left join lateral (
  select p.id, p.sku, p.name
  from public.products p
  where p.is_active
    and (lower(p.name) like '%' || g.description || '%'
         or g.description like '%' || lower(p.name) || '%')
  order by abs(length(p.name) - length(g.description))
  limit 1
) p on true;

grant select on public.fin_online_item_suggestions to authenticated;

-- ---------------------------------------------------------------------
-- 5. Naming one, and costing everything it unblocks
-- ---------------------------------------------------------------------

create or replace function public.fin_map_online_item(
  p_description text,
  p_product_id  uuid,
  p_variant_id  uuid default null
)
returns integer                                  -- orders costed as a result
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r     record;
  n     integer := 0;
  v_who text := coalesce((select email from public.profiles where id = auth.uid()), 'system');
begin
  if not public.is_finance() and not public.fin_is_system() then
    raise exception 'Only finance may name online items';
  end if;
  if nullif(btrim(coalesce(p_description, '')), '') is null then
    raise exception 'Description is required';
  end if;

  insert into public.fin_online_item_map (description, product_id, variant_id, confirmed_by)
  values (btrim(p_description), p_product_id, p_variant_id, v_who)
  on conflict (lower(btrim(description)))
  do update set product_id = excluded.product_id,
                variant_id = excluded.variant_id,
                confirmed_by = excluded.confirmed_by;

  perform set_config('fin.system', 'on', true);

  for r in
    select distinct o.id
    from public.msgr_orders o
    join public.msgr_order_items i on i.order_id = o.id
    where coalesce(o.status, '') in ('shipped', 'delivered')
      and lower(btrim(i.description)) = lower(btrim(p_description))
      and not exists (select 1 from public.fin_journals j
                       where j.source_type = 'msgr_order_cogs' and j.source_id = o.id)
  loop
    if public.fin_cost_online_order(r.id) is not null then n := n + 1; end if;
  end loop;

  perform set_config('fin.system', 'off', true);
  return n;
end;
$$;

grant execute on function public.fin_map_online_item(text, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- 6. How much revenue is still carrying no cost
-- ---------------------------------------------------------------------
-- Read this before trusting a gross margin figure.

create or replace view public.fin_uncosted_revenue as
select 'online order' as source,
       count(*)       as orders,
       sum(o.grand_total) as revenue
from public.msgr_orders o
where coalesce(o.status, '') in ('shipped', 'delivered')
  and not exists (select 1 from public.fin_journals j
                   where j.source_type = 'msgr_order_cogs' and j.source_id = o.id)
union all
select 'pos sale',
       count(*),
       sum(s.total)
from public.sales s
where not exists (select 1 from public.fin_journals j
                   where j.source_type = 'pos_sale_cogs' and j.source_id = s.id);

grant select on public.fin_uncosted_revenue to authenticated;
