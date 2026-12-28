-- Reuse the existing server-only row and its owner/episode lease.
-- Refuse to store interim feedback if the private table has been opened to clients.
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.preach_flow_sunday_reports'::regclass)
    or has_table_privilege('anon', 'public.preach_flow_sunday_reports', 'select')
    or has_table_privilege('authenticated', 'public.preach_flow_sunday_reports', 'select') then
    raise exception 'Sunday reports must be server-only';
  end if;
end $$;
alter table public.preach_flow_sunday_reports add column if not exists video_checkpoint jsonb;
