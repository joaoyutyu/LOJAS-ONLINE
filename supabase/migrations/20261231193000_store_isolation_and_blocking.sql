alter table public.user_profiles
  add column if not exists store_slug text,
  add column if not exists store_name text,
  add column if not exists is_blocked boolean not null default false;

update public.user_profiles
set is_blocked = false
where is_blocked is null;

alter table public.user_profiles
  alter column is_blocked set default false,
  alter column is_blocked set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_profiles'::regclass
      and conname = 'user_profiles_store_slug_key'
  ) then
    alter table public.user_profiles
      add constraint user_profiles_store_slug_key unique (store_slug);
  end if;
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_profiles'::regclass
      and conname = 'user_profiles_store_slug_format_check'
  ) then
    alter table public.user_profiles
      add constraint user_profiles_store_slug_format_check
      check (store_slug is null or store_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
  end if;
end;
$$;

create or replace function public.create_default_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.user_profiles (user_id)
  values (new.id)
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists create_default_user_profile on auth.users;
create trigger create_default_user_profile
  after insert on auth.users
  for each row execute function public.create_default_user_profile();

insert into public.user_profiles (user_id)
select id
from auth.users
on conflict (user_id) do nothing;

alter table public.user_profiles enable row level security;
grant select on public.user_profiles to anon, authenticated;
revoke insert, update on public.user_profiles from authenticated;
grant insert (user_id, avatar_url, banner_url, store_slug, store_name, animal_avatar, updated_at)
  on public.user_profiles to authenticated;
grant update (user_id, avatar_url, banner_url, store_slug, store_name, animal_avatar, updated_at)
  on public.user_profiles to authenticated;
grant all on public.user_profiles to service_role;

drop policy if exists "Anyone can view user profiles" on public.user_profiles;
create policy "Anyone can view user profiles"
  on public.user_profiles for select
  to anon, authenticated
  using (not is_blocked or user_id = (select auth.uid()));

create or replace function public.get_public_store_by_slug(p_slug text)
returns table(store_user_id uuid, store_name text, store_is_blocked boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select
    case when profile.is_blocked then null::uuid else profile.user_id end,
    case when profile.is_blocked then null::text else profile.store_name end,
    profile.is_blocked
  from public.user_profiles as profile
  where profile.store_slug = lower(btrim(p_slug))
  limit 1;
$$;

revoke all on function public.get_public_store_by_slug(text) from public;
grant execute on function public.get_public_store_by_slug(text) to anon, authenticated;

drop policy if exists "Anyone can view ads" on public.ads;
create policy "Anyone can view ads"
  on public.ads for select
  to anon, authenticated
  using (
    moderation_status = 'approved'
    and (
      user_id is null
      or exists (
        select 1
        from public.user_profiles as profile
        where profile.user_id = ads.user_id
          and not profile.is_blocked
      )
    )
  );
