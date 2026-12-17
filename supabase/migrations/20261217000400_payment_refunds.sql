alter table public.payments
  add column if not exists refunded_amount numeric(12,2) not null default 0
    check (refunded_amount >= 0 and refunded_amount <= amount);

create table if not exists public.payment_refunds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  payment_id text not null references public.payments(payment_id) on delete cascade,
  provider text not null check (provider in ('paypal')),
  provider_refund_id text,
  amount numeric(12,2) not null check (amount > 0 and amount <= 1000000),
  currency text not null check (currency in ('USD','EUR','GBP','MWK')),
  status text not null default 'pending' check (status in ('pending','completed','failed')),
  reason text not null default '',
  failure_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(provider,provider_refund_id)
);

alter table public.payment_refunds enable row level security;
alter table public.payment_refunds force row level security;
revoke all on public.payment_refunds from public, anon, authenticated;
grant select on public.payment_refunds to authenticated;
create policy "Users read their own payment refunds"
  on public.payment_refunds for select to authenticated
  using ((select auth.uid()) = user_id);
create index if not exists payment_refunds_user_payment_idx
  on public.payment_refunds(user_id,payment_id,created_at desc);

create or replace function public.yenda_reserve_payment_refund(
  p_user_id uuid, p_payment_id text, p_amount numeric, p_reason text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_payment public.payments%rowtype;
  v_reserved numeric(12,2);
  v_refund_id uuid;
begin
  select * into v_payment from public.payments
   where payment_id = p_payment_id and user_id = p_user_id
   for update;
  if not found then raise exception 'Payment not found.'; end if;
  if v_payment.provider <> 'paypal' or v_payment.status <> 'succeeded'
     or v_payment.provider_capture_id is null then
    raise exception 'This payment cannot be refunded through the connected provider.';
  end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Refund amount must be greater than zero.'; end if;
  select coalesce(sum(amount),0) into v_reserved from public.payment_refunds
   where payment_id = p_payment_id and status in ('pending','completed');
  if p_amount > v_payment.amount - v_reserved then
    raise exception 'Refund exceeds the remaining refundable amount.';
  end if;
  insert into public.payment_refunds(user_id,payment_id,provider,amount,currency,status,reason)
  values(p_user_id,p_payment_id,'paypal',p_amount,v_payment.currency,'pending',left(coalesce(p_reason,''),255))
  returning id into v_refund_id;
  return v_refund_id;
end;
$$;

create or replace function public.yenda_settle_payment_refund(
  p_refund_id uuid, p_provider_refund_id text, p_status text, p_failure_reason text default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_refund public.payment_refunds%rowtype;
begin
  if p_status not in ('pending','completed','failed') then raise exception 'Invalid refund status.'; end if;
  select * into v_refund from public.payment_refunds where id = p_refund_id for update;
  if not found then raise exception 'Refund request not found.'; end if;
  if v_refund.status = 'completed' then return; end if;
  if p_status = 'completed' then
    update public.payments set refunded_amount = refunded_amount + v_refund.amount
      where payment_id = v_refund.payment_id and user_id = v_refund.user_id;
  end if;
  update public.payment_refunds set
    provider_refund_id = coalesce(nullif(p_provider_refund_id,''),provider_refund_id),
    status = p_status,
    failure_reason = case when p_status = 'failed' then left(coalesce(p_failure_reason,'Refund failed at the provider.'),500) else null end,
    updated_at = now()
  where id = p_refund_id;
end;
$$;

revoke all on function public.yenda_reserve_payment_refund(uuid,text,numeric,text) from public, anon, authenticated;
revoke all on function public.yenda_settle_payment_refund(uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.yenda_reserve_payment_refund(uuid,text,numeric,text) to service_role;
grant execute on function public.yenda_settle_payment_refund(uuid,text,text,text) to service_role;
