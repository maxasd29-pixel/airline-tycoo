-- =============================================================================
-- Function privileges, Realtime publication, scheduled processing.
-- =============================================================================

-- Internal functions: callable only by the database owner (SECURITY DEFINER RPCs run as owner).
revoke execute on all functions in schema game from public;
do $$ begin
  execute 'revoke execute on all functions in schema game from anon, authenticated';
exception when undefined_object then null; end $$;
grant execute on function game.is_world_member(uuid), game.is_airline_member(uuid), game.shares_world_with(uuid) to authenticated;
alter default privileges in schema game revoke execute on functions from public;

-- Public RPCs: signed-in users only.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in (
              'create_world','my_worlds','request_join_world','pending_requests','decide_membership','regenerate_invite_code',
              'update_world_settings','create_airline','add_airline_member','sync_world','get_airport_jobs','search_airports',
              'airport_access_quote','unlock_airport','acquire_aircraft','sell_aircraft','update_aircraft','dispatch_flight',
              'quote_flight','start_maintenance','create_route','update_route','route_analysis','loan_offer','take_loan',
              'repay_loan','world_rankings','send_chat','mark_notifications_read','export_world',
              'finance_summary','route_performance','airport_performance','update_airline_identity') loop
    execute format('revoke execute on function %s from public', f.sig);
    begin execute format('revoke execute on function %s from anon', f.sig); exception when undefined_object then null; end;
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;

-- Realtime: public world tables + private tables (Realtime enforces RLS per subscriber).
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'supabase_realtime publication not found (not running on Supabase?) - skipping';
    return;
  end if;
  foreach t in array array['flights','aircraft','airlines','airport_access','routes','world_activity','world_members',
                           'market_listings','jobs','chat_messages','notifications','airline_finances'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- Scheduled processing every minute via pg_cron (enable "pg_cron" under Database -> Extensions first).
-- Without pg_cron the game still works: every client sync and every action reconciles the world lazily.
do $$
begin
  begin
    create extension if not exists pg_cron;
  exception when others then
    raise notice 'pg_cron not available: %. Lazy catch-up processing will be used.', sqlerrm;
    return;
  end;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'gat_world_tick';
    perform cron.schedule('gat_world_tick', '* * * * *', 'select game.cron_tick()');
  end if;
end $$;

insert into public.schema_migrations_app (version, note) values ('20261209000700', 'grants, realtime, cron') on conflict do nothing;
