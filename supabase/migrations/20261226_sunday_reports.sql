-- Run separately before enabling the single-account Sunday coach.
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
alter table public.preach_flow_sunday_reports enable row level security;
revoke all on public.preach_flow_sunday_reports from public, anon, authenticated;
grant select, insert, update, delete on public.preach_flow_sunday_reports to service_role;
commit;
