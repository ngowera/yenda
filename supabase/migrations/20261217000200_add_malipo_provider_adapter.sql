alter table public.provider_accounts
  drop constraint if exists provider_accounts_provider_check;
alter table public.provider_accounts
  add constraint provider_accounts_provider_check
  check (provider in ('paypal','paychangu','malipo'));

alter table public.checkout_sessions
  drop constraint if exists checkout_sessions_provider_check;
alter table public.checkout_sessions
  add constraint checkout_sessions_provider_check
  check (provider in ('paypal','paychangu','malipo'));
