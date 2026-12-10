-- =============================================================================
-- Row-level security.
-- Principle: clients may only READ through RLS. Every write goes through the
-- validated SECURITY DEFINER functions in schema public (RPC) which call internal
-- functions in schema "game" (not exposed by the API).
-- =============================================================================

create or replace function game.is_world_member(p_world uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.world_members m
                  where m.world_id = p_world and m.user_id = auth.uid() and m.status = 'approved');
$$;

create or replace function game.is_airline_member(p_airline uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.airline_members m where m.airline_id = p_airline and m.user_id = auth.uid());
$$;

create or replace function game.shares_world_with(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user = auth.uid() or exists (
    select 1 from public.world_members a join public.world_members b on a.world_id = b.world_id
     where a.user_id = auth.uid() and b.user_id = p_user and a.status in ('approved','pending'));
$$;

grant usage on schema game to authenticated;   -- needed so policies can call the helpers
grant execute on function game.is_world_member(uuid), game.is_airline_member(uuid), game.shares_world_with(uuid) to authenticated;

-- Enable RLS everywhere
do $$
declare t text;
begin
  foreach t in array array['airports','aircraft_models','profiles','worlds','world_settings','world_members',
    'airlines','airline_members','airline_finances','ledger_entries','airport_access','airport_facilities',
    'market_listings','aircraft','aircraft_financials','aircraft_history','maintenance_records','leases','loans',
    'routes','flights','flight_financials','jobs','flight_manifest','market_demand','airline_agreements',
    'world_events','world_activity','chat_messages','notifications','achievements','daily_stats',
    'simulation_events','simulation_checkpoints','action_log','schema_migrations_app']
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- Writes are never granted directly to API roles (defense in depth on top of RLS).
revoke insert, update, delete, truncate on all tables in schema public from anon, authenticated;
grant select on all tables in schema public to authenticated;
revoke select on all tables in schema public from anon;
grant update (display_name) on public.profiles to authenticated;

-- Helper to (re)create a policy idempotently
create or replace function game._policy(p_table text, p_name text, p_cmd text, p_using text) returns void
language plpgsql as $$
begin
  execute format('drop policy if exists %I on public.%I', p_name, p_table);
  execute format('create policy %I on public.%I for %s to authenticated using (%s)', p_name, p_table, p_cmd, p_using);
end $$;

-- Static reference data: any signed-in user
select game._policy('airports', 'airports_read', 'select', 'true');
select game._policy('aircraft_models', 'models_read', 'select', 'true');

-- Profiles: yourself and people you share a world with
select game._policy('profiles', 'profiles_read', 'select', 'game.shares_world_with(id)');
drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- Worlds: members (approved) or the owner; pending members see the world name only via RPC
select game._policy('worlds', 'worlds_read', 'select', 'owner_id = auth.uid() or game.is_world_member(id)');
select game._policy('world_settings', 'world_settings_read', 'select', 'game.is_world_member(world_id)');
select game._policy('world_members', 'world_members_read', 'select',
  'user_id = auth.uid() or game.is_world_member(world_id)');

-- Public world data (visible to every approved member of the world)
select game._policy('airlines', 'airlines_read', 'select', 'game.is_world_member(world_id)');
select game._policy('airline_members', 'airline_members_read', 'select', 'user_id = auth.uid() or game.is_airline_member(airline_id)');
select game._policy('airport_access', 'airport_access_read', 'select', 'game.is_world_member(world_id)');
select game._policy('airport_facilities', 'airport_facilities_read', 'select', 'game.is_world_member(world_id)');
select game._policy('market_listings', 'market_read', 'select', 'game.is_world_member(world_id)');
select game._policy('aircraft', 'aircraft_read', 'select', 'game.is_world_member(world_id)');
select game._policy('aircraft_history', 'aircraft_history_read', 'select', 'game.is_world_member(world_id)');
select game._policy('routes', 'routes_read', 'select', 'game.is_world_member(world_id)');
select game._policy('flights', 'flights_read', 'select', 'game.is_world_member(world_id)');
select game._policy('jobs', 'jobs_read', 'select', 'game.is_world_member(world_id)');
select game._policy('flight_manifest', 'manifest_read', 'select', 'game.is_world_member(world_id)');
select game._policy('market_demand', 'market_demand_read', 'select', 'game.is_world_member(world_id)');
select game._policy('world_activity', 'activity_read', 'select', 'game.is_world_member(world_id)');
select game._policy('world_events', 'events_read', 'select', 'game.is_world_member(world_id)');
select game._policy('chat_messages', 'chat_read', 'select', 'game.is_world_member(world_id)');
select game._policy('achievements', 'achievements_read', 'select', 'game.is_world_member(world_id)');
select game._policy('airline_agreements', 'agreements_read', 'select',
  'game.is_airline_member(proposer_airline_id) or game.is_airline_member(partner_airline_id)');

-- Private airline data (only members of that airline)
select game._policy('airline_finances', 'finances_private', 'select', 'game.is_airline_member(airline_id)');
select game._policy('ledger_entries', 'ledger_private', 'select', 'game.is_airline_member(airline_id)');
select game._policy('aircraft_financials', 'aircraft_fin_private', 'select', 'game.is_airline_member(airline_id)');
select game._policy('maintenance_records', 'mx_private', 'select', 'game.is_airline_member(airline_id)');
select game._policy('leases', 'leases_private', 'select', 'game.is_airline_member(airline_id)');
select game._policy('loans', 'loans_private', 'select', 'game.is_airline_member(airline_id)');
select game._policy('flight_financials', 'flight_fin_private', 'select', 'game.is_airline_member(airline_id)');
select game._policy('notifications', 'notifications_private', 'select', 'game.is_airline_member(airline_id)');
select game._policy('daily_stats', 'daily_stats_private', 'select', 'game.is_airline_member(airline_id)');
select game._policy('action_log', 'action_log_private', 'select', 'game.is_airline_member(airline_id)');
select game._policy('simulation_events', 'sim_events_read', 'select', 'game.is_world_member(world_id)');
select game._policy('simulation_checkpoints', 'sim_ck_read', 'select', 'game.is_world_member(world_id)');
select game._policy('schema_migrations_app', 'schema_read', 'select', 'true');

-- -----------------------------------------------------------------------------
-- New GitHub sign-ins get a profile automatically
-- -----------------------------------------------------------------------------
create or replace function game.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, github_username, display_name, avatar_url)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'user_name', new.raw_user_meta_data->>'preferred_username'),
          coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'user_name', 'Pilot'),
          new.raw_user_meta_data->>'avatar_url')
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function game.handle_new_user();

insert into public.schema_migrations_app (version, note) values ('20261209000200', 'rls') on conflict do nothing;
