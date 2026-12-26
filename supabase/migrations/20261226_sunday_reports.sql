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
