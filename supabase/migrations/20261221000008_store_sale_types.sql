-- Which stores belong to which kind of sale
--
-- A walk-in is rung up at a showroom, an online order ships from an online
-- warehouse, and wholesale goes out of a main warehouse. Offering all eight
-- stores for all three means picking the wrong one is as easy as picking the
-- right one, and nothing downstream can tell the difference afterwards.
--
-- The tie is data, not code: each store says which kinds of sale it serves,
-- and the forms read that. Open a new branch, tick what it does in Setup,
-- and it appears everywhere on its own.

alter table public.stores
  add column if not exists sale_types text[] not null default '{}';

comment on column public.stores.sale_types is
  'Kinds of sale this store serves: walk_in, online, wholesale. Empty means '
  'walk_in, so a newly created store is usable rather than invisible.';

-- What they do today -----------------------------------------------------
-- Showrooms take walk-ins; the ONLINE_* warehouses are what the CRM ships
-- from; the two main warehouses are where wholesale goes out of. If
-- wholesale really runs from one of them, untick the other in Setup - that
-- is a tick, not a code change.

update public.stores set sale_types = array['walk_in']
 where id in ('BAK_STORE', 'MDY_STORE', 'NOKL_STORE', 'WZYT_STORE');

update public.stores set sale_types = array['online']
 where id in ('ONLINE_YGN', 'ONLINE_MDY');

update public.stores set sale_types = array['wholesale']
 where id in ('YGN-WH', 'MDY-WH');

-- Balances brought over from the old system are not a place anything is
-- sold from, so it is offered for nothing.
update public.stores set sale_types = '{}'
 where id = 'OLD';

-- Reading it -------------------------------------------------------------
-- An empty list counts as walk_in, so a store added and not yet ticked
-- still shows up at the till instead of vanishing.

create or replace function public.store_serves(p_store_id text, p_sale_type text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select case
              when s.id = 'OLD' then false
              when cardinality(s.sale_types) = 0 then p_sale_type = 'walk_in'
              else p_sale_type = any (s.sale_types)
            end
       from public.stores s
      where s.id = p_store_id and s.is_active),
    false);
$$;

grant execute on function public.store_serves(text, text) to authenticated;

create or replace view public.fin_store_sale_types as
select s.id,
       s.name,
       s.is_warehouse,
       s.is_active,
       case when cardinality(s.sale_types) = 0 and s.id <> 'OLD'
            then array['walk_in'] else s.sale_types end as sale_types
from public.stores s
order by s.is_warehouse, s.name;

grant select on public.fin_store_sale_types to authenticated;

select * from public.fin_store_sale_types;
