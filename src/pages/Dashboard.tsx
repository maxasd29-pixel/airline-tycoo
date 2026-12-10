import { useGame, useServerNow } from '../state/GameContext';
import { supabase } from '../lib/supabase';
import { airportLabel } from '../lib/airports';
import { model, modelName } from '../lib/models';
import { kg, money, num, relTime, titleCase } from '../lib/format';
import { formatDuration, gameTimeAt } from '../engine/clock';
import { LEVEL_THRESHOLDS, levelForXp, xpForNextLevel } from '../engine/constants';
import { Badge, Bar, Card, Empty, Stat, useAsync } from '../components/ui';
import type { DailyStat, LedgerEntry } from '../lib/types';

export default function Dashboard() {
  const g = useGame();
  const now = useServerNow(1000);
  const a = g.airline!;
  const f = g.finances;
  const mine = g.myAircraft;
  const myFlights = g.flights.filter((x) => x.airline_id === g.airlineId).sort((x, y) => Date.parse(x.arrive_at) - Date.parse(y.arrive_at));
  const ledger = useAsync(async () => {
    const { data } = await supabase.from('ledger_entries').select('*').eq('airline_id', g.airlineId!).order('id', { ascending: false }).limit(12);
    return (data as LedgerEntry[]) ?? [];
  }, [g.airlineId, g.versions.ledger]);
  const ranking = useAsync(async () => {
    const { data } = await supabase.rpc('world_rankings', { p_world: g.worldId });
    return (data as any[]) ?? [];
  }, [g.worldId, g.versions.ledger]);
  const today = useAsync(async () => {
    const { data } = await supabase.from('daily_stats').select('*').eq('airline_id', g.airlineId!).order('game_day', { ascending: false }).limit(2);
    return (data as DailyStat[]) ?? [];
  }, [g.airlineId, g.versions.ledger]);

  const me = ranking.data?.find((r) => r.airline_id === g.airlineId);
  const level = levelForXp(a.xp);
  const next = xpForNextLevel(level);
  const prev = LEVEL_THRESHOLDS[level - 1];
  const day = today.data?.[0];
  const count = (s: string) => mine.filter((x) => x.status === s).length;
  const grounded = mine.filter((x) => x.hours_since_check >= 1.2 * (model(x.model_id)?.mx_interval_h ?? 1e9)).length;
  const mxDue = mine.filter((x) => x.hours_since_check >= 0.8 * (model(x.model_id)?.mx_interval_h ?? 1e9)).length;
  const unread = g.notifications.filter((n) => !n.read_at);

  return (
    <div className="page">
      <div className="stats-grid">
        <Stat label="Cash" value={money(f?.cash_cents)} tone={Number(f?.cash_cents) < 0 ? 'bad' : undefined} />
        <Stat label="Airline valuation" value={money(me?.valuation_cents, { compact: true })} tip="Cash + owned fleet value - debt + 36x trailing 30-day operating profit (if positive)." />
        <Stat label="Today's operating profit" value={money(day ? day.revenue_cents - day.opex_cents : 0, { sign: true })} sub={day ? `game day ${day.game_day}` : 'no activity yet today'} tone={day && day.revenue_cents - day.opex_cents < 0 ? 'bad' : 'good'} />
        <Stat label="Reputation" value={`${Number(a.reputation).toFixed(1)} / 100`} tip="Rises with on-time deliveries; falls with late deliveries and cancellations. Affects demand and airport access." />
        <Stat label="Passengers carried" value={num(f?.passengers_carried)} />
        <Stat label="Cargo carried" value={kg(Number(f?.cargo_kg_carried ?? 0))} />
        <Stat label="Flights completed" value={num(f?.flights_completed)} />
        <Stat label="Debt" value={money(f?.debt_cents)} />
      </div>

      <div className="grid2">
        <Card title="Fleet status" actions={<a href={`#/world/${g.worldId}/fleet`}>Fleet</a>}>
          <div className="row gap wrap">
            <Badge tone="info">{count('flying')} flying</Badge>
            <Badge tone="good">{count('idle')} on ground</Badge>
            <Badge tone="warn">{count('maintenance')} in maintenance</Badge>
            <Badge>{count('delivery')} awaiting delivery</Badge>
            {grounded > 0 && <Badge tone="bad">{grounded} grounded (maintenance overdue)</Badge>}
            {mxDue - grounded > 0 && <Badge tone="warn">{mxDue - grounded} maintenance due soon</Badge>}
          </div>
          <div className="level-box">
            <div className="row between"><strong>Company level {level}</strong><span className="muted small">{num(a.xp)} XP{next ? ` / ${num(next)}` : ''}</span></div>
            {next && <Bar value={a.xp - prev} max={next - prev} />}
            <p className="fine">XP comes from completed flights (passengers, cargo and flight count). Levels unlock aircraft, airports and, at level {g.settings.route_unlock_level}, automated scheduled routes.</p>
          </div>
        </Card>
        <Card title="Upcoming arrivals" actions={<a href={`#/world/${g.worldId}/map`}>Map</a>}>
          {!myFlights.length && <Empty>No aircraft in the air. Open the Dispatch Center to load passengers and cargo.</Empty>}
          <table className="table compact">
            <tbody>
              {myFlights.slice(0, 8).map((fl) => {
                const ac = g.aircraft.find((x) => x.id === fl.aircraft_id);
                const left = Date.parse(fl.arrive_at) - now;
                return (
                  <tr key={fl.id}>
                    <td><strong>{ac?.registration}</strong><div className="muted small">{ac && modelName(ac.model_id)}</div></td>
                    <td>{airportLabel(fl.origin_id)} → {airportLabel(fl.dest_id)}</td>
                    <td>{fl.pax} pax · {kg(fl.cargo_kg)}</td>
                    <td className="right">{left > 0 ? formatDuration(left) : 'arriving...'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      </div>

      <div className="grid2">
        <Card title={`Notifications${unread.length ? ` (${unread.length} new)` : ''}`}
          actions={unread.length > 0 && <button className="small" onClick={() => g.call('mark_notifications_read', { p_airline: g.airlineId })}>Mark read</button>}>
          {!g.notifications.length && <Empty>Nothing yet.</Empty>}
          <ul className="feed">
            {g.notifications.slice(0, 10).map((n) => (
              <li key={n.id} className={n.read_at ? '' : 'unread'}>
                <Badge tone={n.kind === 'achievement' || n.kind === 'level' ? 'good' : n.kind === 'route' ? 'warn' : 'muted'}>{n.kind}</Badge> <strong>{n.title}</strong>
                {n.body && <div className="muted small">{n.body}</div>}
                <div className="fine">{relTime(n.created_at, now)}</div>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Recent transactions" actions={<a href={`#/world/${g.worldId}/finance`}>Ledger</a>}>
          <table className="table compact">
            <tbody>
              {ledger.data?.map((l) => (
                <tr key={l.id}>
                  <td>{titleCase(l.category)}<div className="fine">{l.memo ?? ''}</div></td>
                  <td className="muted small">{g.anchor ? new Date(gameTimeAt(g.anchor, Date.parse(l.occurred_at))).toUTCString().slice(5, 22) : ''}</td>
                  <td className={`right ${l.amount_cents < 0 ? 'neg' : 'pos'}`}>{money(l.amount_cents, { sign: true })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
      <p className="fine">
        Automated operations continue for up to {g.settings.offline_limit_hours} real hours after your last visit, then your airline pauses (no flights, no
        costs) until you return. World speed: {g.settings.sim_speed} game minutes per real minute.
      </p>
    </div>
  );
}
