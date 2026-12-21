-- A set of books for what came over from the old system
--
-- The 726 opening balances were booked against a branch because a voucher
-- needs one, and their report does not say which branch each customer
-- belongs to. That left one shop carrying 208m of receivable it never sold,
-- which makes every per-branch report wrong.
--
-- They get their own place instead: a store called OLD, holding nothing but
-- what was brought forward. Per-branch figures then mean what they say, and
-- the opening balances are still there to be seen and settled.
--
-- Receipts against these customers can be taken at any branch - a payment
-- carries its own store, so paying off an old balance at the Mandalay till
-- posts the cash to Mandalay and clears the balance here. Nothing is locked
-- away.

insert into public.stores (id, name, is_warehouse, is_active)
values ('OLD', 'Old system (brought forward)', false, true)
on conflict (id) do update set name = excluded.name, is_active = true;

-- The vouchers, their journals and their numbers ------------------------

do $$
declare
  v_from text;
  n      integer;
begin
  -- Where they ended up when they were imported
  select v.store_id into v_from
    from public.fin_vouchers v
   where v.source_type = 'opening_ar'
   group by v.store_id
   order by count(*) desc
   limit 1;

  if v_from is null then
    raise notice 'No opening vouchers found - nothing to move';
    return;
  end if;

  if v_from = 'OLD' then
    raise notice 'Already moved';
    return;
  end if;

  -- The journals behind them
  update public.fin_journals j
     set store_id = 'OLD'
   where j.source_type = 'voucher'
     and j.source_id in (select id from public.fin_vouchers where source_type = 'opening_ar');

  -- And the vouchers, numbers included: SV-BAK_STORE-2026-00726 reads as a
  -- Bahan sale otherwise, which is exactly the confusion being removed.
  update public.fin_vouchers v
     set store_id   = 'OLD',
         voucher_no = replace(v.voucher_no, '-' || v_from || '-', '-OLD-')
   where v.source_type = 'opening_ar';

  get diagnostics n = row_count;
  raise notice 'Moved % opening vouchers from % to OLD', n, v_from;
end $$;

-- An import run again puts them straight there
insert into public.fin_settings (key, value, label)
values ('opening_store', 'OLD', 'Where balances brought forward are booked')
on conflict (key) do update set value = excluded.value;

-- What each branch is owed now, with the brought-forward balances apart
create or replace view public.fin_receivable_by_store as
select coalesce(s.name, v.store_id)                            as store,
       count(*)                                                as vouchers,
       round(sum(v.total - coalesce(v.paid_amount,0)
                         - coalesce(v.discount_taken,0)), 2)   as owed
from public.fin_vouchers v
left join public.stores s on s.id = v.store_id
where v.kind in ('sale', 'income')
  and coalesce(v.status, '') <> 'void'
  and round(v.total - coalesce(v.paid_amount,0) - coalesce(v.discount_taken,0), 2) > 0
group by 1
order by 3 desc;

grant select on public.fin_receivable_by_store to authenticated;

select * from public.fin_receivable_by_store;
