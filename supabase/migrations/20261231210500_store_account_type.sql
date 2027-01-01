alter table public.user_profiles
  add column if not exists store_type text not null default 'store';

update public.user_profiles
set store_type = 'store'
where store_type is null;

alter table public.user_profiles
  alter column store_type set default 'store',
  alter column store_type set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_profiles'::regclass
      and conname = 'user_profiles_store_type_check'
  ) then
    alter table public.user_profiles
      add constraint user_profiles_store_type_check
      check (store_type in ('store', 'pharmacy'));
  end if;
end;
$$;

drop function if exists public.get_public_store_by_slug(text);
create function public.get_public_store_by_slug(p_slug text)
returns table(store_user_id uuid, store_name text, store_is_blocked boolean, store_type text)
language sql
stable
security definer
set search_path = ''
as $$
  select
    case when profile.is_blocked then null::uuid else profile.user_id end,
    case when profile.is_blocked then null::text else profile.store_name end,
    profile.is_blocked,
    case when profile.is_blocked then null::text else profile.store_type end
  from public.user_profiles as profile
  where profile.store_slug = lower(btrim(p_slug))
  limit 1;
$$;

revoke all on function public.get_public_store_by_slug(text) from public;
grant execute on function public.get_public_store_by_slug(text) to anon, authenticated;
