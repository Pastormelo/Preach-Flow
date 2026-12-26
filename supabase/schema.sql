create table if not exists public.preach_flow_user_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  app_state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.preach_flow_user_state enable row level security;

drop policy if exists "Users can read their own Preach Flow state" on public.preach_flow_user_state;
create policy "Users can read their own Preach Flow state"
on public.preach_flow_user_state
for select
to authenticated
using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their own Preach Flow state" on public.preach_flow_user_state;
create policy "Users can insert their own Preach Flow state"
on public.preach_flow_user_state
for insert
to authenticated
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own Preach Flow state" on public.preach_flow_user_state;
create policy "Users can update their own Preach Flow state"
on public.preach_flow_user_state
for update
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own Preach Flow state" on public.preach_flow_user_state;
create policy "Users can delete their own Preach Flow state"
on public.preach_flow_user_state
for delete
to authenticated
using ((select auth.uid()) = user_id);

-- ---- Sharing and Delivery Center ----
-- Read-only share links. Anonymous visitors can ONLY read a payload through
-- the token-gated function below; the table itself is never selectable by anon.
create table if not exists public.preach_flow_shared_views (
  token text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  sermon_id text not null,
  kind text not null,
  payload jsonb not null default '{}'::jsonb,
  revoked boolean not null default false,
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.preach_flow_shared_views enable row level security;

drop policy if exists "Owners manage their shared views" on public.preach_flow_shared_views;
create policy "Owners manage their shared views"
on public.preach_flow_shared_views
for all
to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create or replace function public.preach_flow_get_shared_view(share_token text)
returns jsonb
language sql
security definer
stable
set search_path = public
as $$
  select payload || jsonb_build_object('updatedAt', updated_at, 'kind', kind)
  from public.preach_flow_shared_views
  where token = share_token
    and revoked = false
    and (expires_at is null or expires_at > now());
$$;

grant execute on function public.preach_flow_get_shared_view(text) to anon, authenticated;

-- Once a shared view token is revoked, prevent any update or upsert (such as
-- a delayed Follow Live update) from reactivating it. New links mint a new token.
create or replace function public.preach_flow_prevent_share_reactivation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.revoked = true and new.revoked = false then
    raise exception 'Revoked share links cannot be reactivated; generate a new token instead.'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists preach_flow_no_share_reactivation on public.preach_flow_shared_views;
create trigger preach_flow_no_share_reactivation
before update on public.preach_flow_shared_views
for each row
execute function public.preach_flow_prevent_share_reactivation();

-- Sunday coach pilot. Apply before enabling scheduled discovery.
-- Browser sessions never access this table directly.
begin;
create table if not exists public.preach_flow_sunday_reports (
  owner_id uuid not null references auth.users(id) on delete cascade,
  episode_id text not null,
  video_id text not null check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
  title text not null,
  published_at timestamptz not null,
  status text not null check (status in ('processing', 'waiting', 'ready')),
  attempts integer not null check (attempts between 1 and 3),
  lease_id uuid,
  retry_at timestamptz,
  report jsonb,
  primary key (owner_id, episode_id),
  unique (owner_id, video_id),
  check ((status = 'ready') = (report is not null)),
  check ((status = 'processing') = (lease_id is not null))
);
-- Also upgrade a staging table created by an earlier version of this script.
-- Do not automatically reschedule existing jobs or incur new video charges.
alter table public.preach_flow_sunday_reports
  drop constraint if exists sunday_reports_retry_required;
alter table public.preach_flow_sunday_reports
  add constraint sunday_reports_retry_required
  check (status = 'ready' or retry_at is not null);
alter table public.preach_flow_sunday_reports enable row level security;
revoke all on public.preach_flow_sunday_reports from public, anon, authenticated;
grant select, insert, update, delete on public.preach_flow_sunday_reports to service_role;
commit;

-- Verification. Expect true, zero rows and zero rows respectively.
-- select relrowsecurity from pg_class
-- where oid = 'public.preach_flow_sunday_reports'::regclass;
-- select grantee, privilege_type from information_schema.table_privileges
-- where table_schema = 'public' and table_name = 'preach_flow_sunday_reports'
-- and grantee in ('anon', 'authenticated', 'PUBLIC');
-- select status, count(*) from public.preach_flow_sunday_reports
-- where status <> 'ready' and retry_at is null group by status;
--
-- Rollback. Disable both feature flags and wait for outstanding work first.
-- Keep existing reports private and preserve the table for recovery.
-- revoke all on public.preach_flow_sunday_reports from service_role;
-- To restore access, rerun this migration.
