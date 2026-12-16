create unique index if not exists developer_apps_one_account_api_per_user
  on public.developer_apps (user_id)
  where name = 'Yenda Pay Account API' and platform_type = 'api';
