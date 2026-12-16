-- Allow one-time links to collect an amount entered by the payer at checkout.
alter table public.payment_links
  add column if not exists amount_mode text not null default 'fixed';

alter table public.payment_links
  alter column amount drop not null;

alter table public.payment_links
  drop constraint if exists payment_links_amount_mode_check;
alter table public.payment_links
  add constraint payment_links_amount_mode_check
  check (amount_mode in ('fixed', 'customer'));

alter table public.payment_links
  drop constraint if exists payment_links_amount_mode_amount_check;
alter table public.payment_links
  add constraint payment_links_amount_mode_amount_check
  check (
    (amount_mode = 'fixed' and amount is not null)
    or (amount_mode = 'customer' and amount is null and billing_interval is null and product_id is null)
  );
