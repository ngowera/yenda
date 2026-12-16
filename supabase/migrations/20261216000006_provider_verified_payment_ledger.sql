-- Only verified server-side provider callbacks may create payment ledger rows.
drop policy if exists "Users can create only their own test payments" on public.payments;
revoke insert on table public.payments from public, anon, authenticated;
grant select on table public.payments to authenticated;
