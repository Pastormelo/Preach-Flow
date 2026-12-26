-- Migration: Prevent revoked shared view links from being reactivated
-- Scope: public.preach_flow_shared_views ONLY. Does not modify existing rows,
--        RLS policies, or any other tables.
-- Safe to apply via Supabase SQL Editor or `supabase db push`.

begin;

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

commit;

-- ============================================================================
-- VERIFICATION QUERIES (run separately after applying the migration)
-- ============================================================================
--
-- 1. Confirm trigger function exists and pins search_path:
--
-- select
--   n.nspname as schema_name,
--   p.proname as function_name,
--   p.proconfig as config
-- from pg_proc p
-- join pg_namespace n on n.oid = p.pronamespace
-- where n.nspname = 'public'
--   and p.proname = 'preach_flow_prevent_share_reactivation';
--
-- 2. Confirm BEFORE UPDATE trigger is attached and enabled ('O' = origin/active):
--
-- select
--   tgname as trigger_name,
--   tgrelid::regclass as table_name,
--   tgenabled as enabled_state,
--   pg_get_triggerdef(oid) as definition
-- from pg_trigger
-- where tgrelid = 'public.preach_flow_shared_views'::regclass
--   and not tgisinternal
--   and tgname = 'preach_flow_no_share_reactivation';
--
-- 3. Non-destructive transactional behavior test (rolls back all writes):
--    Replace <existing_test_user_uuid> with a real auth.users(id) UUID in a
--    staging/dev database, then execute inside a transaction that ends in ROLLBACK.
--
-- begin;
-- do $$
-- declare
--   v_user_id uuid := '<existing_test_user_uuid>';
--   v_token text := 'pf_verify_trigger_' || md5(random()::text);
--   v_blocked_update boolean := false;
--   v_blocked_upsert boolean := false;
-- begin
--   -- Insert active share link
--   insert into public.preach_flow_shared_views (token, user_id, sermon_id, kind, payload, revoked)
--   values (v_token, v_user_id, 'sermon-verify', 'production', '{"v":1}'::jsonb, false);
--
--   -- Ordinary update on active link must succeed
--   update public.preach_flow_shared_views
--      set payload = '{"v":1,"currentSection":"Point 1"}'::jsonb,
--          updated_at = now()
--    where token = v_token and user_id = v_user_id and revoked = false;
--
--   -- Revocation must succeed
--   update public.preach_flow_shared_views
--      set revoked = true, updated_at = now()
--    where token = v_token and user_id = v_user_id;
--
--   -- Idempotent re-revocation must also succeed
--   update public.preach_flow_shared_views
--      set revoked = true, updated_at = now()
--    where token = v_token and user_id = v_user_id;
--
--   -- Reactivation via UPDATE must fail with check_violation (23514)
--   begin
--     update public.preach_flow_shared_views
--        set revoked = false, updated_at = now()
--      where token = v_token and user_id = v_user_id;
--   exception when check_violation then
--     v_blocked_update := true;
--   end;
--   if not v_blocked_update then
--     raise exception 'Expected UPDATE reactivation to be blocked';
--   end if;
--
--   -- Reactivation via UPSERT (INSERT ... ON CONFLICT DO UPDATE) must fail
--   begin
--     insert into public.preach_flow_shared_views (token, user_id, sermon_id, kind, payload, revoked)
--     values (v_token, v_user_id, 'sermon-verify', 'production', '{"v":1,"reactivated":true}'::jsonb, false)
--     on conflict (token) do update
--       set payload = excluded.payload,
--           revoked = excluded.revoked,
--           updated_at = now();
--   exception when check_violation then
--     v_blocked_upsert := true;
--   end;
--   if not v_blocked_upsert then
--     raise exception 'Expected UPSERT reactivation to be blocked';
--   end if;
--
--   raise notice 'Verification passed: ordinary update, revocation, and reactivation blocks all confirmed.';
-- end $$;
-- rollback;
--
-- ============================================================================
-- ROLLBACK INSTRUCTIONS (removes trigger and function without touching rows)
-- ============================================================================
--
-- begin;
-- drop trigger if exists preach_flow_no_share_reactivation on public.preach_flow_shared_views;
-- drop function if exists public.preach_flow_prevent_share_reactivation();
-- commit;
--
-- Confirm rollback (both queries should return 0 rows):
--
-- select tgname from pg_trigger
--  where tgrelid = 'public.preach_flow_shared_views'::regclass
--    and not tgisinternal
--    and tgname = 'preach_flow_no_share_reactivation';
--
-- select proname from pg_proc p
--  join pg_namespace n on n.oid = p.pronamespace
--  where n.nspname = 'public'
--    and p.proname = 'preach_flow_prevent_share_reactivation';
