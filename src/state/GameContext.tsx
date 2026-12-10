import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { supabase, friendlyError } from '../lib/supabase';
import type { Airline, AirportAccess, Aircraft, Finances, Flight, Notification, Route, World } from '../lib/types';
import { DEFAULT_SETTINGS, type WorldSettings } from '../engine/constants';
import { makeAnchor, serverNow, type ClockAnchor } from '../engine/clock';
import { ensureAirports, loadNetworkAirports } from '../lib/airports';

type Slice = 'world' | 'airlines' | 'finances' | 'aircraft' | 'flights' | 'routes' | 'access' | 'notifications';
const ALL: Slice[] = ['world', 'airlines', 'finances', 'aircraft', 'flights', 'routes', 'access', 'notifications'];

export type Connection = 'online' | 'offline' | 'reconnecting';

export interface GameState {
  worldId: string;
  userId: string;
  world: World | null;
  settings: WorldSettings;
  airlineId: string | null;
  airline: Airline | null;
  airlines: Airline[];
  finances: Finances | null;
  aircraft: Aircraft[];
  myAircraft: Aircraft[];
  flights: Flight[];
  routes: Route[];
  access: AirportAccess[];
  myAccess: Set<number>;
  notifications: Notification[];
  anchor: ClockAnchor | null;
  connection: Connection;
  lastSyncMs: number | null;
  lastSavedMs: number | null;
  saving: boolean;
  ready: boolean;
  loadError: string | null;
  versions: Record<'jobs' | 'market' | 'activity' | 'ledger' | 'chat', number>;
  nowMs: () => number;
  syncNow: () => Promise<void>;
  refresh: (slices?: Slice[]) => Promise<void>;
  call: <T = any>(fn: string, args: Record<string, unknown>) => Promise<T>;
  airlineById: (id: string | null | undefined) => Airline | undefined;
}

const Ctx = createContext<GameState | null>(null);

export function useGame(): GameState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useGame outside GameProvider');
  return v;
}

/** Re-renders every `ms` and returns the current server-time estimate. */
export function useServerNow(ms = 1000): number {
  const g = useGame();
  const [t, setT] = useState(() => g.nowMs());
  useEffect(() => {
    const id = window.setInterval(() => setT(g.nowMs()), ms);
    return () => window.clearInterval(id);
  }, [g, ms]);
  return t;
}

export function GameProvider({ worldId, userId, children }: { worldId: string; userId: string; children: ReactNode }) {
  const [world, setWorld] = useState<World | null>(null);
  const [settings, setSettings] = useState<WorldSettings>(DEFAULT_SETTINGS);
  const [airlineId, setAirlineId] = useState<string | null>(null);
  const [airlines, setAirlines] = useState<Airline[]>([]);
  const [finances, setFinances] = useState<Finances | null>(null);
  const [aircraft, setAircraft] = useState<Aircraft[]>([]);
  const [flights, setFlights] = useState<Flight[]>([]);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [access, setAccess] = useState<AirportAccess[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [anchor, setAnchor] = useState<ClockAnchor | null>(null);
  const [connection, setConnection] = useState<Connection>(navigator.onLine ? 'online' : 'offline');
  const [lastSyncMs, setLastSyncMs] = useState<number | null>(null);
  const [lastSavedMs, setLastSavedMs] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [versions, setVersions] = useState({ jobs: 0, market: 0, activity: 0, ledger: 0, chat: 0 });

  const anchorRef = useRef<ClockAnchor | null>(null);
  const airlineRef = useRef<string | null>(null);
  airlineRef.current = airlineId;

  const nowMs = useCallback(() => {
    const a = anchorRef.current;
    return a ? serverNow(a, performance.now()) : Date.now();
  }, []);

  const refresh = useCallback(
    async (slices: Slice[] = ALL) => {
      const aid = airlineRef.current;
      const jobs: Promise<unknown>[] = [];
      const want = new Set(slices);
      if (want.has('world')) {
        jobs.push(
          supabase.from('worlds').select('*').eq('id', worldId).maybeSingle().then(({ data }) => data && setWorld(data as World)),
          supabase.from('world_settings').select('*').eq('world_id', worldId).maybeSingle()
            .then(({ data }) => data && setSettings({ ...DEFAULT_SETTINGS, ...(data as any), sim_speed: Number((data as any).sim_speed) })),
        );
      }
      if (want.has('airlines'))
        jobs.push(supabase.from('airlines').select('*').eq('world_id', worldId).then(({ data }) => setAirlines((data as Airline[]) ?? [])));
      if (want.has('finances') && aid)
        jobs.push(supabase.from('airline_finances').select('*').eq('airline_id', aid).maybeSingle().then(({ data }) => setFinances(data as Finances)));
      if (want.has('aircraft'))
        jobs.push(
          supabase.from('aircraft').select('*').eq('world_id', worldId).not('status', 'in', '("sold","returned")')
            .then(({ data }) => setAircraft((data as Aircraft[]) ?? [])),
        );
      if (want.has('flights'))
        jobs.push(supabase.from('flights').select('*').eq('world_id', worldId).eq('status', 'enroute').then(({ data }) => setFlights((data as Flight[]) ?? [])));
      if (want.has('routes'))
        jobs.push(supabase.from('routes').select('*').eq('world_id', worldId).neq('status', 'deleted').then(({ data }) => setRoutes((data as Route[]) ?? [])));
      if (want.has('access'))
        jobs.push(
          supabase.from('airport_access').select('airline_id,airport_id,kind,unlocked_at').eq('world_id', worldId)
            .then(async ({ data }) => {
              const rows = (data as AirportAccess[]) ?? [];
              await ensureAirports(rows.map((r) => r.airport_id));
              setAccess(rows);
            }),
        );
      if (want.has('notifications') && aid)
        jobs.push(
          supabase.from('notifications').select('*').eq('airline_id', aid).order('created_at', { ascending: false }).limit(40)
            .then(({ data }) => setNotifications((data as Notification[]) ?? [])),
        );
      await Promise.all(jobs);
    },
    [worldId],
  );

  const syncNow = useCallback(async () => {
    const t0 = performance.now();
    const { data, error } = await supabase.rpc('sync_world', { p_world: worldId });
    if (error) {
      setLoadError(friendlyError(error));
      throw error;
    }
    const t1 = performance.now();
    // Server time + half the round trip; the device clock is never used for game logic.
    const a = makeAnchor(data, (t0 + t1) / 2);
    anchorRef.current = a;
    setAnchor(a);
    setLastSyncMs(Date.parse(data.server_now));
    if (data.airline_id !== airlineRef.current) {
      airlineRef.current = data.airline_id;
      setAirlineId(data.airline_id);
    }
    setLoadError(null);
  }, [worldId]);

  // Initial load
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await loadNetworkAirports();
        await syncNow();
        await refresh();
        if (alive) setReady(true);
      } catch (e) {
        if (alive) setLoadError(friendlyError(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [syncNow, refresh]);

  // Periodic reconciliation (server completes arrivals, scheduled flights, charges)
  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine) syncNow().then(() => refresh(['finances', 'aircraft', 'flights'])).catch(() => {});
    }, 30000);
    return () => window.clearInterval(id);
  }, [syncNow, refresh]);

  // One timer for the next arrival of my aircraft, so completions appear promptly
  useEffect(() => {
    if (!airlineId || !anchor) return;
    const mine = flights.filter((f) => f.airline_id === airlineId).map((f) => Date.parse(f.arrive_at));
    if (!mine.length) return;
    const next = Math.min(...mine);
    const delay = Math.max(1500, next - nowMs() + 1500);
    if (delay > 10 * 60 * 1000) return;
    const id = window.setTimeout(() => {
      syncNow().then(() => refresh(['finances', 'aircraft', 'flights', 'notifications', 'airlines'])).catch(() => {});
      setVersions((v) => ({ ...v, jobs: v.jobs + 1, ledger: v.ledger + 1 }));
    }, delay);
    return () => window.clearTimeout(id);
  }, [flights, airlineId, anchor, nowMs, syncNow, refresh]);

  // Realtime subscriptions (RLS-filtered by Supabase per subscriber)
  useEffect(() => {
    if (!ready) return;
    const pending = new Set<Slice>();
    let timer: number | undefined;
    const queue = (s: Slice) => {
      pending.add(s);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const list = [...pending];
        pending.clear();
        refresh(list).catch(() => {});
      }, 400);
    };
    const bump = (k: keyof typeof versions) => setVersions((v) => ({ ...v, [k]: v[k] + 1 }));
    const filter = `world_id=eq.${worldId}`;
    // typed loosely: realtime overloads differ between supabase-js minor versions
    const ch: any = supabase.channel(`world:${worldId}`);
    const on = (table: string, cb: () => void, f = filter) =>
      ch.on('postgres_changes' as any, { event: '*', schema: 'public', table, filter: f }, cb);
    on('aircraft', () => queue('aircraft'));
    on('flights', () => queue('flights'));
    on('airlines', () => queue('airlines'));
    on('airport_access', () => queue('access'));
    on('routes', () => queue('routes'));
    on('world_activity', () => bump('activity'));
    on('market_listings', () => bump('market'));
    on('jobs', () => bump('jobs'));
    on('chat_messages', () => bump('chat'));
    if (airlineId) {
      on('notifications', () => queue('notifications'), `airline_id=eq.${airlineId}`);
      on('airline_finances', () => {
        queue('finances');
        bump('ledger');
      }, `airline_id=eq.${airlineId}`);
    }
    ch.subscribe((status: string) => {
      if (status === 'SUBSCRIBED') setConnection(navigator.onLine ? 'online' : 'offline');
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') setConnection(navigator.onLine ? 'reconnecting' : 'offline');
    });
    return () => {
      window.clearTimeout(timer);
      supabase.removeChannel(ch);
    };
  }, [ready, worldId, airlineId, refresh]);

  // Network status: show offline state, revalidate on reconnect / tab focus
  useEffect(() => {
    const revalidate = () => {
      syncNow().then(() => refresh()).then(() => setConnection('online')).catch(() => setConnection('reconnecting'));
      setVersions((v) => ({ jobs: v.jobs + 1, market: v.market + 1, activity: v.activity + 1, ledger: v.ledger + 1, chat: v.chat + 1 }));
    };
    const offline = () => setConnection('offline');
    const vis = () => document.visibilityState === 'visible' && revalidate();
    window.addEventListener('online', revalidate);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', vis);
    return () => {
      window.removeEventListener('online', revalidate);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [syncNow, refresh]);

  const call = useCallback(
    async <T,>(fn: string, args: Record<string, unknown>): Promise<T> => {
      if (!navigator.onLine) throw new Error('You are offline - nothing was changed. Reconnect and try again.');
      setSaving(true);
      try {
        const { data, error } = await supabase.rpc(fn, args);
        if (error) throw new Error(friendlyError(error));
        setLastSavedMs(Date.now());
        await refresh(['finances', 'aircraft', 'flights', 'routes', 'access', 'airlines', 'notifications']);
        setVersions((v) => ({ ...v, jobs: v.jobs + 1, ledger: v.ledger + 1, market: v.market + 1 }));
        return data as T;
      } finally {
        setSaving(false);
      }
    },
    [refresh],
  );

  const value = useMemo<GameState>(() => {
    const airline = airlines.find((a) => a.id === airlineId) ?? null;
    const myAircraft = aircraft.filter((a) => a.airline_id === airlineId);
    const myAccess = new Set(access.filter((a) => a.airline_id === airlineId).map((a) => Number(a.airport_id)));
    return {
      worldId, userId, world, settings, airlineId, airline, airlines, finances, aircraft, myAircraft, flights, routes,
      access, myAccess, notifications, anchor, connection, lastSyncMs, lastSavedMs, saving, ready, loadError, versions,
      nowMs, syncNow, refresh, call,
      airlineById: (id) => airlines.find((a) => a.id === id),
    };
  }, [worldId, userId, world, settings, airlineId, airlines, finances, aircraft, flights, routes, access, notifications,
      anchor, connection, lastSyncMs, lastSavedMs, saving, ready, loadError, versions, nowMs, syncNow, refresh, call]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
