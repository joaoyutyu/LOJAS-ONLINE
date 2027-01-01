alter table public.account_plans
  add column if not exists ad_limit integer not null default 50;

update public.account_plans
set ad_limit = 50
where ad_limit not in (0, 50, 150);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.account_plans'::regclass
      and conname = 'account_plans_ad_limit_check'
  ) then
    alter table public.account_plans
      add constraint account_plans_ad_limit_check
      check (ad_limit in (0, 50, 150));
  end if;
end;
$$;

create or replace function public.enforce_account_ad_limit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  account_ad_count bigint;
  account_ad_limit integer;
begin
  if new.user_id is null then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));

  select ad_limit into account_ad_limit
  from public.account_plans
  where user_id = new.user_id;
  account_ad_limit := coalesce(account_ad_limit, 50);

  if account_ad_limit = 0 then
    return new;
  end if;

  select count(*) into account_ad_count
  from public.ads
  where user_id = new.user_id;

  if account_ad_count >= account_ad_limit then
    raise exception using
      errcode = 'P0001',
      message = 'AD_ACCOUNT_LIMIT:' || account_ad_limit::text;
  end if;

  return new;
end;
$$;

create or replace function public.admin_set_account_plan(target_user_id uuid, target_plan text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  changed_at timestamptz := now();
begin
  if target_plan not in ('free', 'partner') then
    raise exception using errcode = '22023', message = 'O plano solicitado não é válido.';
  end if;

  insert into public.account_plans (user_id, plan, updated_at)
  values (target_user_id, target_plan, changed_at)
  on conflict (user_id) do update
    set plan = excluded.plan, updated_at = excluded.updated_at;

  if target_plan = 'free' then
    update public.ad_boosts
    set expires_at = changed_at
    where user_id = target_user_id
      and expires_at > changed_at;

    delete from public.featured_ads as featured
    using public.ads as ad
    where featured.ad_id = ad.id
      and ad.user_id = target_user_id;
  end if;
end;
$$;

revoke all on function public.enforce_account_ad_limit() from public, anon, authenticated;
revoke all on function public.admin_set_account_plan(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_set_account_plan(uuid, text) to service_role;
