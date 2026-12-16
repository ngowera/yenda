-- Keep the existing event-trigger helper unavailable as an API function.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated, service_role;
