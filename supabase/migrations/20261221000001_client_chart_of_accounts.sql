-- The client's own chart of accounts replaces the one I seeded
--
-- The finance manager sent the headings her team already works in, cleaned
-- of what they no longer use. They are five-digit and grouped her way
-- (10001 sales, 20001 purchase, 30001 fixed assets, 40001 payable,
-- 50001 receivable, 60001 admin, 60050 operation, 60080 repair, 70001 other
-- income). The app's 1000/2000/4000 codes were mine, not the business's, so
-- hers win: she is the person who has to find an account at ten at night.
--
-- Existing accounts are RENUMBERED IN PLACE, not deleted and recreated, so
-- every journal line already posted follows its account without being
-- touched. Codes referenced as text - fin_settings, the delivery partners,
-- each voucher's control account - are rewritten in the same transaction.
--
-- Her list carries no cash, bank, wallet, stock or equity headings, so those
-- are added in her numbering: 30100 for cash and the banks she named
-- (AYA, KBZ, CB, KPay 1, KPay 2, AYA Pay, Wave Pay), 30200 for stock,
-- 80001 for equity. Her structure is kept except for one correction: Sale
-- Discount (10003) is treated as contra revenue rather than an expense, so
-- the P&L shows net sales.

-- Column 1: so a heading can say where it is entered -----------------------

alter table public.fin_accounts
  add column if not exists entry_screen text,
  add column if not exists entry_mode   text;

comment on column public.fin_accounts.entry_screen is
  'Which page of the app posts to this account';
comment on column public.fin_accounts.entry_mode is
  'auto = the system posts it, manual = finance types it, both';

-- Codes move, so the expense-category link must follow ----------------------

alter table public.fin_expense_categories
  drop constraint if exists fin_expense_categories_account_code_fkey;
alter table public.fin_expense_categories
  add constraint fin_expense_categories_account_code_fkey
  foreign key (account_code) references public.fin_accounts(code)
  on update cascade;

-- 1. Renumber what is already there ----------------------------------------
-- Two passes through a temporary prefix: her 10001 and my 1000 can collide
-- mid-flight otherwise.

update public.fin_accounts set code = 'TMP-' || code where code in ('1000','1010','1100','1110','1120','1130','1200','1210','1220','1221','1230','1300','1310','1350','1400','1500','2000','2015','2030','2040','2050','2100','2120','2130','2200','3000','3100','4000','4010','4020','4100','4110','4120','4130','4200','4900','5000','5100','5110','5200','5300','5400','5500','5600','5610','5700','5800','5900');

update public.fin_accounts set code='30101', name='Cash in Hand', name_my='ငွေသား - ဆိုင်', type='asset', parent_code='30100' where code='TMP-1000';
update public.fin_accounts set code='30102', name='Petty Cash', name_my='ငွေသား - ရုံးခန်း', type='asset', parent_code='30100' where code='TMP-1010';
update public.fin_accounts set code='30110', name='Bank', name_my='ဘဏ်', type='asset', parent_code='30100' where code='TMP-1100';
update public.fin_accounts set code='30120', name='KPay 1', name_my='ကေပေး ၁', type='asset', parent_code='30100' where code='TMP-1110';
update public.fin_accounts set code='30123', name='Wave Pay', name_my='ဝေ့ဗ်ပေး', type='asset', parent_code='30100' where code='TMP-1120';
update public.fin_accounts set code='30130', name='Card / POS Terminal', name_my='ကတ်စက်', type='asset', parent_code='30100' where code='TMP-1130';
update public.fin_accounts set code='50001', name='Account Receivable', name_my='ရရန်ရှိ', type='asset', parent_code=null where code='TMP-1200';
update public.fin_accounts set code='50002', name='AR - COD in transit', name_my='ရရန်ရှိ - COD လမ်းမှာ', type='asset', parent_code='50001' where code='TMP-1210';
update public.fin_accounts set code='50003', name='AR - Delivery Partner', name_my='ရရန်ရှိ - ပို့ဆောင်ကုမ္ပဏီ', type='asset', parent_code='50001' where code='TMP-1220';
update public.fin_accounts set code='50031', name='AR - Royal Express', name_my='ရရန်ရှိ - Royal Express', type='asset', parent_code='50003' where code='TMP-1221';
update public.fin_accounts set code='50004', name='Staff Advance & Other Receivable', name_my='ဝန်ထမ်းအကြို / အခြား ရရန်', type='asset', parent_code='50001' where code='TMP-1230';
update public.fin_accounts set code='30201', name='Inventory', name_my='ကုန်ပစ္စည်း လက်ကျန်', type='asset', parent_code='30200' where code='TMP-1300';
update public.fin_accounts set code='30202', name='Goods in Transit', name_my='လမ်းမှာကုန်', type='asset', parent_code='30200' where code='TMP-1310';
update public.fin_accounts set code='30203', name='Consignment Stock', name_my='အပ်ကုန်', type='asset', parent_code='30200' where code='TMP-1350';
update public.fin_accounts set code='30000', name='Fixed Assets', name_my='ပုံသေပိုင်ဆိုင်မှု', type='asset', parent_code=null where code='TMP-1400';
update public.fin_accounts set code='50005', name='Supplier Advance', name_my='ပေးသွင်းသူ ငွေကြိုပေး', type='asset', parent_code='50001' where code='TMP-1500';
update public.fin_accounts set code='40001', name='Account Payable', name_my='ပေးရန်ရှိ', type='liability', parent_code=null where code='TMP-2000';
update public.fin_accounts set code='40002', name='Goods Received Not Invoiced (GRNI)', name_my='ကုန်ရောက် bill မရသေး', type='liability', parent_code='40001' where code='TMP-2015';
update public.fin_accounts set code='40003', name='Consignment Payable', name_my='အပ်ကုန် ပေးရန်', type='liability', parent_code='40001' where code='TMP-2030';
update public.fin_accounts set code='40004', name='Delivery Partner Payable', name_my='ပို့ဆောင်ကုမ္ပဏီ ပေးရန်', type='liability', parent_code='40001' where code='TMP-2040';
update public.fin_accounts set code='40005', name='Salary Payable', name_my='လစာ ပေးရန်', type='liability', parent_code='40001' where code='TMP-2050';
update public.fin_accounts set code='40008', name='Tax Payable', name_my='အခွန် ပေးရန်', type='liability', parent_code='40001' where code='TMP-2100';
update public.fin_accounts set code='40006', name='Customer Deposit', name_my='ဝယ်သူ စရံ', type='liability', parent_code='40001' where code='TMP-2120';
update public.fin_accounts set code='40007', name='Customer Refund Payable', name_my='ဝယ်သူကို ပြန်အမ်းရန်', type='liability', parent_code='40001' where code='TMP-2130';
update public.fin_accounts set code='40009', name='Accrued Expenses', name_my='မပေးရသေးသော စရိတ်', type='liability', parent_code='40001' where code='TMP-2200';
update public.fin_accounts set code='80001', name='Owner Capital', name_my='ပိုင်ရှင် ရင်းနှီးငွေ', type='equity', parent_code=null where code='TMP-3000';
update public.fin_accounts set code='80002', name='Retained Earnings', name_my='သိမ်းဆည်းအမြတ်', type='equity', parent_code=null where code='TMP-3100';
update public.fin_accounts set code='10001', name='Sales (Default)', name_my='အရောင်း', type='income', parent_code='10000' where code='TMP-4000';
update public.fin_accounts set code='10010', name='Sales - Wholesale', name_my='အရောင်း - လက်ကား', type='income', parent_code='10000' where code='TMP-4010';
update public.fin_accounts set code='10011', name='Sales - Online', name_my='အရောင်း - အွန်လိုင်း', type='income', parent_code='10000' where code='TMP-4020';
update public.fin_accounts set code='70000', name='Other Income', name_my='အခြား ဝင်ငွေ', type='income', parent_code=null where code='TMP-4100';
update public.fin_accounts set code='70001', name='Delivery Income', name_my='ပို့ဆောင်ခ ရငွေ', type='income', parent_code='70000' where code='TMP-4110';
update public.fin_accounts set code='70007', name='Supplier Commission Income', name_my='ကော်မရှင် ရငွေ', type='income', parent_code='70000' where code='TMP-4120';
update public.fin_accounts set code='70008', name='Deposit Forfeited', name_my='စရံ သိမ်းရငွေ', type='income', parent_code='70000' where code='TMP-4130';
update public.fin_accounts set code='70004', name='Discount Received', name_my='လျှော့ငွေ ရရှိ', type='income', parent_code='70000' where code='TMP-4200';
update public.fin_accounts set code='10004', name='Return In', name_my='အရောင်း ပြန်လာ', type='income', parent_code='10000' where code='TMP-4900';
update public.fin_accounts set code='20020', name='Cost of Goods Sold', name_my='ရောင်းကုန်အရင်း', type='expense', parent_code='20000' where code='TMP-5000';
update public.fin_accounts set code='20001', name='Purchase (Local)', name_my='အဝင်ဝယ် - ပြည်တွင်း', type='expense', parent_code='20000' where code='TMP-5100';
update public.fin_accounts set code='20009', name='Inventory Damage', name_my='ကုန်ပျက်စီး', type='expense', parent_code='20000' where code='TMP-5110';
update public.fin_accounts set code='10003', name='Sale Discount', name_my='အရောင်း လျှော့ငွေ', type='income', parent_code='10000' where code='TMP-5200';
update public.fin_accounts set code='60010', name='Salary', name_my='လစာ', type='expense', parent_code='60000' where code='TMP-5300';
update public.fin_accounts set code='60016', name='Rent-Showroom(YGN)', name_my='ဆိုင်ခ - YGN', type='expense', parent_code='60000' where code='TMP-5400';
update public.fin_accounts set code='60005', name='Electric Meter Bill', name_my='မီတာခ', type='expense', parent_code='60000' where code='TMP-5500';
update public.fin_accounts set code='60056', name='Transport Charges', name_my='သယ်ယူပို့ဆောင်ခ', type='expense', parent_code='60049' where code='TMP-5600';
update public.fin_accounts set code='60063', name='Delivery Charges', name_my='ပို့ဆောင်ခ', type='expense', parent_code='60049' where code='TMP-5610';
update public.fin_accounts set code='60050', name='Marketing Expense', name_my='ကြော်ငြာ', type='expense', parent_code='60000' where code='TMP-5700';
update public.fin_accounts set code='60012', name='Bank Charges', name_my='ဘဏ်ခ', type='expense', parent_code='60000' where code='TMP-5800';
update public.fin_accounts set code='60009', name='General Expenses', name_my='အထွေထွေ', type='expense', parent_code='60000' where code='TMP-5900';

-- 2. Her headings, and the blocks she had no codes for ---------------------

insert into public.fin_accounts (code, name, name_my, type, parent_code, is_cash, is_bank, is_control, sort_order) values
  ('10000','Revenue / Sales','အရောင်း','income',null,false,false,false,1000),
  ('20000','Purchase & Cost','အဝင်ဝယ် နှင့် အရင်း','expense',null,false,false,false,2000),
  ('30100','Cash & Bank','ငွေသား နှင့် ဘဏ်','asset',null,false,false,false,3010),
  ('30111','AYA Bank','AYA ဘဏ်','asset','30100',false,false,false,3011),
  ('30112','KBZ Bank','KBZ ဘဏ်','asset','30100',false,false,false,3011),
  ('30113','CB Bank','CB ဘဏ်','asset','30100',false,false,false,3011),
  ('30121','KPay 2','ကေပေး ၂','asset','30100',false,false,false,3012),
  ('30122','AYA Pay','AYA ပေး','asset','30100',false,false,false,3012),
  ('30200','Inventory','ကုန်ပစ္စည်း','asset',null,false,false,false,3020),
  ('60000','Administration Expense','ရုံးသုံး စရိတ်','expense',null,false,false,false,6000),
  ('60049','Operation Expense','လုပ်ငန်းသုံး စရိတ်','expense',null,false,false,false,6004),
  ('60079','Repair & Maintenance','ပြုပြင်ထိန်းသိမ်း','expense',null,false,false,false,6007),
  ('10002','Foc',null,'income','10000',false,false,false,1000),
  ('10005','Cash Refund For Sale return',null,'income','10000',false,false,false,1000),
  ('20002','Purchase (Foreign)',null,'expense','20000',false,false,false,2000),
  ('20003','Purchase (Consignment)',null,'expense','20000',false,false,false,2000),
  ('20004','Carriage inward',null,'expense','20000',false,false,false,2000),
  ('20005','Foregin Purchase Deli Charges',null,'expense','20000',false,false,false,2000),
  ('20006','Purchase Discount',null,'expense','20000',false,false,false,2000),
  ('20007','Return Out',null,'expense','20000',false,false,false,2000),
  ('20008','Adjustment',null,'expense','20000',false,false,false,2000),
  ('20010','Damage Control A/C',null,'expense','20000',false,false,false,2001),
  ('30001','Office Equipement',null,'asset','30000',false,false,false,3000),
  ('30002','Computer & Accessories',null,'asset','30000',false,false,false,3000),
  ('30003','Phone',null,'asset','30000',false,false,false,3000),
  ('30004','Land & Building',null,'asset','30000',false,false,false,3000),
  ('30005','7I-4220',null,'asset','30000',false,false,false,3000),
  ('30006','4T-8447',null,'asset','30000',false,false,false,3000),
  ('30007','Depreciation for Fixed Assets',null,'asset','30000',false,false,false,3000),
  ('60001','Office Expenses',null,'expense','60000',false,false,false,6000),
  ('60002','Staff-စားစရိတ်',null,'expense','60000',false,false,false,6000),
  ('60003','Printing & Stationery',null,'expense','60000',false,false,false,6000),
  ('60004','Internet-Wifi Bill',null,'expense','60000',false,false,false,6000),
  ('60006','Water Meter Bill',null,'expense','60000',false,false,false,6000),
  ('60007','Carriage Outward(ကုန်ပို့ခ)',null,'expense','60000',false,false,false,6000),
  ('60008','Phone Bill',null,'expense','60000',false,false,false,6000),
  ('60011','Staff Uniform',null,'expense','60000',false,false,false,6001),
  ('60013','Agency Fees',null,'expense','60000',false,false,false,6001),
  ('60014','Audit Fees',null,'expense','60000',false,false,false,6001),
  ('60015','Gift & Donation',null,'expense','60000',false,false,false,6001),
  ('60017','Staff Bonus',null,'expense','60000',false,false,false,6001),
  ('60018','Rent-Main Store',null,'expense','60000',false,false,false,6001),
  ('60019','Rent-Hostel',null,'expense','60000',false,false,false,6001),
  ('60020','လုပ်ငန်းလိုင်စင်',null,'expense','60000',false,false,false,6002),
  ('60021','ဝန်ထမ်းထောက်ပံ့စရိတ်',null,'expense','60000',false,false,false,6002),
  ('60022','Office Supply',null,'expense','60000',false,false,false,6002),
  ('60023','Training Expense',null,'expense','60000',false,false,false,6002),
  ('60024','Staff-Travelling Expense',null,'expense','60000',false,false,false,6002),
  ('60025','YCDC Expenses',null,'expense','60000',false,false,false,6002),
  ('60026','Bank Loan Interest',null,'expense','60000',false,false,false,6002),
  ('60027','Medicine Expense',null,'expense','60000',false,false,false,6002),
  ('60028','Cleaning Expense',null,'expense','60000',false,false,false,6002),
  ('60029','Drinking Water',null,'expense','60000',false,false,false,6002),
  ('60030','Software Charges -',null,'expense','60000',false,false,false,6003),
  ('60031','Security Expenses',null,'expense','60000',false,false,false,6003),
  ('60032','အခွန်',null,'expense','60000',false,false,false,6003),
  ('60033','HR Management & Business Plan Fee',null,'expense','60000',false,false,false,6003),
  ('60034','Management-Travelling Expense',null,'expense','60000',false,false,false,6003),
  ('60051','Printing & Stationery',null,'expense','60049',false,false,false,6005),
  ('60052','General Expenses',null,'expense','60049',false,false,false,6005),
  ('60053','Fuel Expense',null,'expense','60049',false,false,false,6005),
  ('60054','Petrol Expense - Cycle',null,'expense','60049',false,false,false,6005),
  ('60055','Salary',null,'expense','60049',false,false,false,6005),
  ('60057','Packing Material(ထုပ်ပိုးပစ္စည်း)',null,'expense','60049',false,false,false,6005),
  ('60058','Money Adjust',null,'expense','60049',false,false,false,6005),
  ('60059','Promotion Expense',null,'expense','60049',false,false,false,6005),
  ('60060','Gate Fees',null,'expense','60049',false,false,false,6006),
  ('60061','Police Charges',null,'expense','60049',false,false,false,6006),
  ('60062','Facebook Boost',null,'expense','60049',false,false,false,6006),
  ('60064','Communication Charges -(VPN)',null,'expense','60049',false,false,false,6006),
  ('60065','Advertising Expenses',null,'expense','60049',false,false,false,6006),
  ('60066','Gifts & Entertainment Expenses',null,'expense','60049',false,false,false,6006),
  ('60080','Repair & Maintenance - Car',null,'expense','60079',false,false,false,6008),
  ('60081','Repair & Maintenance -Air Con',null,'expense','60079',false,false,false,6008),
  ('60082','Repair & Maintenance -Building',null,'expense','60079',false,false,false,6008),
  ('60083','Repair & Maintenance -Other',null,'expense','60079',false,false,false,6008),
  ('70002','Staff Fine ကြေးရငွေ',null,'income','70000',false,false,false,7000),
  ('70003','Bank Interest',null,'income','70000',false,false,false,7000),
  ('70005','Cash over / under received from Customer',null,'income','70000',false,false,false,7000),
  ('70006','၀န်ထမ်းအဆောင်ကြေး ရငွေ',null,'income','70000',false,false,false,7000)
on conflict (code) do nothing;


-- Cash and bank flags, so the cashbook and bank pages can find them
update public.fin_accounts set is_cash = true  where code in ('30101','30102');
update public.fin_accounts set is_bank = true  where code in ('30110','30111','30112','30113','30120','30121','30122','30123','30130');
update public.fin_accounts set is_control = true where code in ('40001','50001');

-- Her 'Liability' group holds the two control accounts; put them where they belong
update public.fin_accounts set type = 'liability' where code = '40001';
update public.fin_accounts set type = 'asset'     where code = '50001';

-- One heading for daily cash over and short, used both ways ----------------
-- 70005 is hers. A debit balance on it means the till was short, a credit
-- that it was over; it is not two accounts.
update public.fin_accounts
   set name    = 'Cash Over / Short',
       name_my = 'ပိုငွေ / လိုငွေ (နေ့စဉ်)'
 where code = '70005';


-- 3. Everything that names an account by code ------------------------------

insert into public.fin_settings (key, value, label) values ('ar_account','50001','ar account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('ap_account','40001','ap account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('sales_account','10001','sales account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('purchase_account','20001','purchase account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('tax_account','40008','tax account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('discount_allowed','10003','discount allowed') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('discount_received','70004','discount received') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('cash_account','30101','cash account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('bank_account','30110','bank account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('cod_account','50002','cod account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('partner_ar_account','50003','partner ar account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('partner_ap_account','40004','partner ap account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('partner_commission_account','60063','partner commission account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('grni_account','40002','grni account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('supplier_advance_account','50005','supplier advance account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('customer_deposit_account','40006','customer deposit account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('customer_refund_account','40007','customer refund account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('deposit_forfeited_account','70008','deposit forfeited account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('sales_return_account','10004','sales return account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('damage_account','20009','damage account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('bank_charge_account','60012','bank charge account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('consignment_stock_account','30203','consignment stock account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('consignment_payable_account','40003','consignment payable account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('consignment_commission_account','70007','consignment commission account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('goods_in_transit_account','30202','goods in transit account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('inventory_account','30201','inventory account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('cogs_account','20020','cogs account') on conflict (key) do update set value = excluded.value;
insert into public.fin_settings (key, value, label) values ('cash_over_short_account','70005','cash over short account') on conflict (key) do update set value = excluded.value;

update public.fin_delivery_partners set
  ar_account_code = case when ar_account_code = '1220' then '50003'
                         when ar_account_code ~ '^122[0-9]$' then '5003' || right(ar_account_code, 1)
                         else ar_account_code end,
  ap_account_code = '40004',
  commission_account_code = '60063';

-- Each partner's own sub-account is numbered her way too: 50031, 50032, ...
create or replace function public.fin_partner_account()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_code text;
begin
  if coalesce(new.ar_account_code, '50003') <> '50003' then
    return new;
  end if;

  select n::text into v_code
  from generate_series(50031, 50099) n
  where not exists (select 1 from public.fin_accounts a where a.code = n::text)
  order by n
  limit 1;

  if v_code is null then
    return new;
  end if;

  insert into public.fin_accounts (code, name, name_my, type, parent_code, sort_order, entry_screen, entry_mode)
  values (v_code, 'AR - ' || new.name, 'ရရန်ရှိ — ' || coalesce(new.name_my, new.name),
          'asset', '50003', 5003, 'Receivable', 'auto')
  on conflict (code) do nothing;

  new.ar_account_code := v_code;
  return new;
end;
$fn$;

update public.fin_vouchers set control_account_code = m.new
from (values ('1200','50001'),('1210','50002'),('1220','50003'),('1230','50004'),
             ('2000','40001'),('2030','40003')) as m(old, new)
where fin_vouchers.control_account_code = m.old;


-- 4. Where each heading is entered -----------------------------------------
-- The question the finance manager actually asked: which screen do I type
-- this one in? Anything marked auto is posted by the system from POS,
-- merchandising or the Messenger CRM and must not be typed by hand.

update public.fin_accounts set entry_screen = s.screen, entry_mode = s.mode
from (values
  ('10001','Sales','auto'), ('10010','Sales','auto'), ('10011','Sales','auto'),
  ('10002','Sales','auto'), ('10003','Sales','auto'), ('10004','Return & Adjust','manual'),
  ('10005','Return & Adjust','manual'),
  ('20001','Purchase','auto'), ('20002','Purchase','auto'), ('20003','Purchase','auto'),
  ('20004','Purchase','manual'), ('20005','Purchase','manual'), ('20006','Purchase','manual'),
  ('20007','Return & Adjust','manual'), ('20008','Return & Adjust','manual'),
  ('20009','Return & Adjust','manual'), ('20010','Return & Adjust','manual'),
  ('20020','Sales','auto'),
  ('30101','Cash & Bank','both'), ('30102','Cash & Bank','both'),
  ('30110','Cash & Bank','manual'), ('30111','Cash & Bank','manual'),
  ('30112','Cash & Bank','manual'), ('30113','Cash & Bank','manual'),
  ('30120','Cash & Bank','auto'), ('30121','Cash & Bank','auto'),
  ('30122','Cash & Bank','auto'), ('30123','Cash & Bank','auto'),
  ('30130','Cash & Bank','auto'),
  ('30201','Purchase','auto'), ('30202','Purchase','manual'), ('30203','Purchase','manual'),
  ('40001','Payable','auto'), ('40002','Purchase','auto'), ('40003','Payable','auto'),
  ('40004','Payable','auto'), ('40005','Expense','manual'), ('40006','Sales','auto'),
  ('40007','Return & Adjust','auto'), ('40008','Journal','manual'), ('40009','Journal','manual'),
  ('50001','Receivable','auto'), ('50002','Receivable','auto'), ('50003','Receivable','auto'),
  ('50004','Expense','manual'), ('50005','Purchase','manual'),
  ('70001','Sales','auto'), ('70004','Payable','manual'), ('70005','Cash & Bank','manual'),
  ('70007','Sales','auto'), ('70008','Return & Adjust','manual'),
  ('80001','Journal','manual'), ('80002','Journal','manual')
) as s(code, screen, mode)
where fin_accounts.code = s.code;

-- Everything left is an expense heading, typed on the Expense page
update public.fin_accounts
   set entry_screen = 'Expense', entry_mode = 'manual'
 where entry_screen is null
   and type = 'expense'
   and code >= '60000';

-- Fixed assets are bought, so they are entered with the purchase or by journal
update public.fin_accounts
   set entry_screen = 'Purchase', entry_mode = 'manual'
 where entry_screen is null and code like '300%' and code <> '30000';

update public.fin_accounts
   set entry_screen = 'Journal', entry_mode = 'manual'
 where entry_screen is null;

-- 5. The list she can read -------------------------------------------------

create or replace view public.fin_account_guide as
select a.code,
       a.name,
       a.name_my,
       a.type,
       p.name            as group_name,
       a.entry_screen,
       a.entry_mode,
       a.is_active
from public.fin_accounts a
left join public.fin_accounts p on p.code = a.parent_code
order by a.code;

grant select on public.fin_account_guide to authenticated;
