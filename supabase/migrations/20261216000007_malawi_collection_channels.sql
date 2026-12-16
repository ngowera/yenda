alter table public.checkout_sessions
  add column if not exists payment_method text,
  add column if not exists provider_metadata jsonb not null default '{}'::jsonb;

alter table public.payments drop constraint if exists payments_payment_method_check;
alter table public.payments add constraint payments_payment_method_check
  check (payment_method in ('Visa ···· 4242','Mastercard ···· 8210','Apple Pay','Link','PayPal','PayChangu','Airtel Money','TNM Mpamba','Bank transfer'));
