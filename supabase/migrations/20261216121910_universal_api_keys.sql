alter table public.api_keys
  drop constraint if exists api_keys_environment_check;

alter table public.api_keys
  add constraint api_keys_environment_check
  check (environment in ('test', 'live', 'both'));

create or replace function public.yenda_replace_universal_api_key_pair(
  p_user_id uuid,
  p_app_id uuid,
  p_publishable_prefix text,
  p_publishable_hash text,
  p_secret_prefix text,
  p_secret_hash text
) returns void
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  if left(p_publishable_prefix, length('pk_yenda_')) <> 'pk_yenda_'
     or left(p_secret_prefix, length('sk_yenda_')) <> 'sk_yenda_'
     or p_publishable_hash !~ '^[a-f0-9]{64}$'
     or p_secret_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid API key material';
  end if;

  if not exists (
    select 1 from public.developer_apps
    where id = p_app_id and user_id = p_user_id
  ) then
    raise exception 'App does not belong to the supplied account';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_app_id::text || ':universal', 0)
  );

  update public.api_keys
  set revoked_at = pg_catalog.now()
  where user_id = p_user_id
    and app_id = p_app_id
    and revoked_at is null;

  insert into public.api_keys
    (user_id, app_id, environment, key_type, key_prefix, key_hash)
  values
    (p_user_id, p_app_id, 'both', 'publishable', p_publishable_prefix, p_publishable_hash),
    (p_user_id, p_app_id, 'both', 'secret', p_secret_prefix, p_secret_hash);
end;
$function$;

revoke all on function public.yenda_replace_universal_api_key_pair(uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.yenda_replace_universal_api_key_pair(uuid, uuid, text, text, text, text) to service_role;
