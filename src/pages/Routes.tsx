import { useMemo, useState } from 'react';
import { useGame } from '../state/GameContext';
import { supabase } from '../lib/supabase';
import { airport, airportLabel, networkAirports, searchLocal, type AirportLite } from '../lib/airports';
import { model, modelName } from '../lib/models';
import { money, pct, uuid } from '../lib/format';
import { queryParam } from '../lib/router';
import { distanceKm } from '../engine/geo';
import { fareCents, odDailyDemand } from '../engine/flight';
import { tierConst } from '../engine/constants';
import { Badge, Card, Empty, ErrorText, NotBuilt, useAsync } from '../components/ui';
import type { Route } from '../lib/types';

function AirportPicker({ value, onChange, label }: { value: number | null; onChange: (id: number) => void; label: string }) {
  const [q, setQ] = useState('');
  const res = q.length >= 2 ? searchLocal(q, 8) : [];
  const a = airport(value);
  return (
    <div className="picker">
      <label>{label}
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={a ? `${a.iata ?? a.icao} · ${a.name}` : 'Search airport...'} />
      </label>
      {res.length > 0 && <div className="results">{res.map((r) => <button key={r.id} className="hq-item" onClick={() => { onChange(r.id); setQ(''); }}>{r.iata ?? r.icao} · {r.name} · {r.city}</button>)}</div>}
    </div>
  );
}

export default function Routes() {
  const g = useGame();
  const [a, setA] = useState<number | null>(() => (queryParam('a') ? Number(queryParam('a')) : g.airline?.hq_airport_id ?? null));
  const [b, setB] = useState<number | null>(() => (queryParam('b') ? Number(queryParam('b')) : null));
  const unlocked = (g.airline?.level ?? 1) >= g.settings.route_unlock_level;
  const myRoutes = g.routes.filter((r) => r.airline_id === g.airlineId);
  const perf = useAsync(async () => {
    const { data } = await supabase.rpc('route_performance', { p_airline: g.airlineId, p_days: 7 });
    return (data as any[]) ?? [];
  }, [g.airlineId, g.versions.ledger]);

  return (
    <div className="page">
      {!unlocked && (
        <div className="banner info">
          Automated scheduled routes unlock at company level {g.settings.route_unlock_level} (you are level {g.airline?.level}). Until then, grow with manual dispatch.
          Route analysis below already works.
        </div>
      )}
      <Card title={`Your scheduled routes (${myRoutes.length})`}>
        {!myRoutes.length && <Empty>No scheduled routes yet.</Empty>}
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Route</th><th>Aircraft</th><th>Fare</th><th>Min LF</th><th>Status</th><th className="right">Flights (7 game days)</th><th className="right">Load factor</th><th className="right">Profit</th><th /></tr></thead>
            <tbody>{myRoutes.map((r) => <RouteRow key={r.id} r={r} perf={perf.data?.find((p) => p.route_id === r.id)} />)}</tbody>
          </table>
        </div>
        <p className="fine">Each route has one assigned aircraft that flies back and forth automatically - also while you are offline (up to {g.settings.offline_limit_hours} real hours). Tickets are sold from a shared, finite market split between every airline on the same airport pair.</p>
      </Card>

      <div className="grid2">
        <Card title="Route analysis">
          <div className="grid2">
            <AirportPicker label="From" value={a} onChange={setA} />
            <AirportPicker label="To" value={b} onChange={setB} />
          </div>
          {a && b && a !== b ? <Analysis a={a} b={b} unlocked={unlocked} /> : <Empty>Pick two airports to forecast demand, competition and profitability for every compatible aircraft.</Empty>}
        </Card>
        <Discovery onPick={(x, y) => { setA(x); setB(y); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />
      </div>
      <NotBuilt phase={4}>Codeshares, interline connections and multi-aircraft frequencies on a single route.</NotBuilt>
    </div>
  );
}

function RouteRow({ r, perf }: { r: Route; perf?: any }) {
  const g = useGame();
  const [edit, setEdit] = useState(false);
  const [fare, setFare] = useState(r.fare_cents / 100);
  const [minLf, setMinLf] = useState(Math.round(Number(r.min_load_factor) * 100));
  const [interval, setInterval_] = useState(r.min_departure_interval_game_min ?? 0);
  const [err, setErr] = useState<string | null>(null);
  const ac = g.aircraft.find((x) => x.id === r.aircraft_id);
  const upd = async (args: Record<string, unknown>) => {
    setErr(null);
    try {
      await g.call('update_route', { p_airline: g.airlineId, p_route: r.id, p_status: null, p_fare_cents: null, p_min_load_factor: null, p_cargo: null, p_min_interval_game_min: null, ...args });
      setEdit(false);
    } catch (e: any) { setErr(e.message); }
  };
  const lf = perf && perf.seats_flown > 0 ? perf.pax / perf.seats_flown : null;
  return (
    <>
      <tr>
        <td><strong>{airportLabel(r.origin_id)} ↔ {airportLabel(r.dest_id)}</strong></td>
        <td>{ac ? `${ac.registration} · ${model(ac.model_id)?.model}` : '-'}</td>
        <td>{money(r.fare_cents)}</td>
        <td>{pct(r.min_load_factor)}</td>
        <td><Badge tone={r.status === 'active' ? 'good' : 'warn'}>{r.status}</Badge>{r.suspended_reason && <div className="fine">{r.suspended_reason}</div>}</td>
        <td className="right">{perf?.flights ?? 0}</td>
        <td className="right">{lf == null ? '-' : pct(lf)}</td>
        <td className={`right ${perf?.profit_cents < 0 ? 'neg' : 'pos'}`}>{perf ? money(perf.profit_cents, { compact: true }) : '-'}</td>
        <td className="row gap">
          {r.status === 'active' ? <button className="small" onClick={() => upd({ p_status: 'suspended' })}>Suspend</button>
            : <button className="small primary" onClick={() => upd({ p_status: 'active' })}>Resume</button>}
          <button className="small" onClick={() => setEdit(!edit)}>Edit</button>
          <button className="small danger" onClick={() => confirm('Delete this route? The aircraft returns to manual dispatch.') && upd({ p_status: 'deleted' })}>Delete</button>
        </td>
      </tr>
      {edit && (
        <tr><td colSpan={9}>
          <div className="row gap wrap">
            <label>Economy fare $<input type="number" min={1} value={fare} onChange={(e) => setFare(Number(e.target.value))} /></label>
            <label>Minimum load factor %<input type="number" min={0} max={95} value={minLf} onChange={(e) => setMinLf(Number(e.target.value))} /></label>
            <label>Min game minutes between departures (0 = as often as possible)<input type="number" min={0} value={interval} onChange={(e) => setInterval_(Number(e.target.value))} /></label>
            <button className="primary small" onClick={() => upd({ p_fare_cents: Math.round(fare * 100), p_min_load_factor: minLf / 100, p_min_interval_game_min: interval })}>Save</button>
          </div>
          <ErrorText error={err} />
        </td></tr>
      )}
      {err && !edit && <tr><td colSpan={9}><ErrorText error={err} /></td></tr>}
    </>
  );
}

function Analysis({ a, b, unlocked }: { a: number; b: number; unlocked: boolean }) {
  const g = useGame();
  const res = useAsync(async () => {
    const { data, error } = await supabase.rpc('route_analysis', { p_airline: g.airlineId, p_origin: a, p_dest: b });
    if (error) throw error;
    return data as any;
  }, [a, b, g.airlineId]);
  const [acId, setAcId] = useState('');
  const [fare, setFare] = useState<number | ''>('');
  const [minLf, setMinLf] = useState(30);
  const [interval, setInterval_] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const d = res.data;
  const available = g.myAircraft.filter((x) => !x.route_id && x.status !== 'delivery');
  const inNet = g.myAccess.has(a) && g.myAccess.has(b);
  const best = d?.aircraft?.length ? [...d.aircraft].sort((x: any, y: any) => y.daily_profit_cents - x.daily_profit_cents)[0] : null;
  const create = async () => {
    setErr(null); setOk(null);
    try {
      await g.call('create_route', { p_airline: g.airlineId, p_origin: a, p_dest: b, p_aircraft: acId, p_fare_cents: fare === '' ? null : Math.round(Number(fare) * 100),
        p_min_load_factor: minLf / 100, p_cargo: true, p_min_interval_game_min: interval || null, p_auto_mx: true, p_request: uuid() });
      setOk('Route created - the aircraft will start flying it automatically.');
    } catch (e: any) { setErr(e.message); }
  };
  return (
    <div>
      <ErrorText error={res.error} />
      {d && (
        <>
          <div className="row gap wrap">
            <Badge tone="info">{Math.round(d.distance_km).toLocaleString()} km</Badge>
            <Badge>{Math.round(d.daily_demand_each_way)} pax/day each way (simulated)</Badge>
            <Badge tone={d.competing_routes ? 'warn' : 'good'}>{d.competing_routes} competing route(s)</Badge>
            <Badge>Suggested fare {money(d.suggested_fare_cents)}</Badge>
          </div>
          <div className="table-wrap">
            <table className="table compact">
              <thead><tr><th>Aircraft</th><th className="right">Exp. load</th><th className="right">LF</th><th className="right">Break-even LF</th><th className="right">Revenue</th><th className="right">Cost</th><th className="right">Profit / flight</th><th className="right">Profit / day</th></tr></thead>
              <tbody>
                {d.aircraft.map((x: any) => (
                  <tr key={x.model_id} className={best?.model_id === x.model_id ? 'on' : ''}>
                    <td>{x.model} {x.owned && <Badge tone="good">owned</Badge>}{x.unlock_level > (g.airline?.level ?? 1) && <Badge>L{x.unlock_level}</Badge>}</td>
                    <td className="right">{x.expected_load}</td>
                    <td className="right">{pct(x.load_factor)}</td>
                    <td className="right">{pct(x.breakeven_load_factor)}</td>
                    <td className="right">{money(x.revenue_cents, { compact: true })}</td>
                    <td className="right">{money(x.cost_cents, { compact: true })}</td>
                    <td className={`right ${x.profit_cents < 0 ? 'neg' : 'pos'}`}>{money(x.profit_cents, { compact: true })}</td>
                    <td className={`right ${x.daily_profit_cents < 0 ? 'neg' : 'pos'}`}>{money(x.daily_profit_cents, { compact: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {best && (
            <p className="small">
              <strong>Why {best.model} leads:</strong> with about {Math.round(d.daily_demand_each_way)} passengers per day each way, it reaches a {pct(best.load_factor)} load factor
              against a {pct(best.breakeven_load_factor)} break-even. Bigger aircraft spread fixed costs over more seats but only win when demand fills them;
              smaller ones fly more often and stay above break-even on thin markets. {d.note}
            </p>
          )}
          <h4>Launch a scheduled route</h4>
          {!unlocked ? <p className="muted small">Unlocks at company level {g.settings.route_unlock_level}.</p> : !inNet ? <p className="muted small">Open stations at both airports first.</p> : (
            <div className="row gap wrap">
              <select value={acId} onChange={(e) => setAcId(e.target.value)}>
                <option value="">Assign aircraft...</option>
                {available.map((x) => <option key={x.id} value={x.id}>{x.registration} · {modelName(x.model_id)}</option>)}
              </select>
              <label>Fare $<input type="number" placeholder={String(Math.round(d.suggested_fare_cents / 100))} value={fare} onChange={(e) => setFare(e.target.value === '' ? '' : Number(e.target.value))} /></label>
              <label>Min LF %<input type="number" min={0} max={95} value={minLf} onChange={(e) => setMinLf(Number(e.target.value))} /></label>
              <label>Min interval (game min)<input type="number" min={0} value={interval} onChange={(e) => setInterval_(Number(e.target.value))} /></label>
              <button className="primary" disabled={!acId} onClick={create}>Create route</button>
            </div>
          )}
          <ErrorText error={err} />
          {ok && <div className="ok">{ok}</div>}
        </>
      )}
    </div>
  );
}

/** Route discovery from the simulated economy (same demand model the server uses). */
function Discovery({ onPick }: { onPick: (a: number, b: number) => void }) {
  const g = useGame();
  const [mode, setMode] = useState<'underserved' | 'demand' | 'regional' | 'cargo' | 'hub'>('underserved');
  const stations = [...g.myAccess].map((id) => airport(id)).filter(Boolean) as AirportLite[];
  const list = useMemo(() => {
    const comp = new Map<string, number>();
    g.routes.filter((r) => r.status === 'active').forEach((r) => {
      const k = [Math.min(r.origin_id, r.dest_id), Math.max(r.origin_id, r.dest_id)].join('-');
      comp.set(k, (comp.get(k) ?? 0) + 1);
    });
    if (mode === 'hub') {
      return stations.map((s) => {
        const near = networkAirports().filter((x) => x.id !== s.id && distanceKm(s.lat, s.lon, x.lat, x.lon) < 1200);
        const demand = near.reduce((acc, x) => acc + odDailyDemand(g.settings, s.tier, x.tier, distanceKm(s.lat, s.lon, x.lat, x.lon)), 0);
        return { a: s, b: s, km: 0, demand, comp: 0, score: demand, note: `${near.length} scheduled airports within 1,200 km` };
      }).sort((x, y) => y.score - x.score).slice(0, 10);
    }
    const maxRange = Math.max(800, ...g.myAircraft.map((a) => model(a.model_id)?.range_km ?? 0));
    const others = networkAirports();
    const pairs: any[] = [];
    for (const s of stations) {
      for (const x of others) {
        if (x.id === s.id || x.cls === 0) continue;
        const km = distanceKm(s.lat, s.lon, x.lat, x.lon);
        if (km < 80 || km > 6000) continue;
        if (mode !== 'demand' && km > maxRange) continue; // only pairs the current fleet can fly
        if (mode === 'regional' && (km > 800 || x.tier > 3)) continue;
        if (mode === 'cargo' && (x.tier < 4 || s.tier < 3)) continue;
        const k = [Math.min(s.id, x.id), Math.max(s.id, x.id)].join('-');
        const c = comp.get(k) ?? 0;
        if (mode === 'underserved' && c > 0) continue;
        // keep suggestions actionable: skip airports the airline cannot open yet (except "highest demand" view)
        if (mode !== 'demand' && !g.myAccess.has(x.id) && tierConst.accessLevel(x.tier) > (g.airline?.level ?? 1)) continue;
        const demand = odDailyDemand(g.settings, s.tier, x.tier, km);
        const score = mode === 'demand' ? demand : (demand / (c + 1)) * fareCents(g.settings, km) / 1e4;
        pairs.push({ a: s, b: x, km, demand, comp: c, score, note: g.myAccess.has(x.id) ? 'both in network' : tierConst.accessLevel(x.tier) > (g.airline?.level ?? 1) ? `needs level ${tierConst.accessLevel(x.tier)}` : 'needs station' });
      }
    }
    const seen = new Set<string>();
    return pairs.sort((x, y) => y.score - x.score).filter((p) => {
      const k = [Math.min(p.a.id, p.b.id), Math.max(p.a.id, p.b.id)].join('-');
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, 15);
  }, [mode, g.myAccess, g.routes, g.settings, g.airline?.level, g.myAircraft]);
  return (
    <Card title="Route discovery" actions={
      <select value={mode} onChange={(e) => setMode(e.target.value as any)}>
        <option value="underserved">Underserved (no competitor)</option>
        <option value="demand">Highest demand</option>
        <option value="regional">Profitable regional (&lt;800 km)</option>
        <option value="cargo">Cargo opportunities</option>
        <option value="hub">Potential hub locations</option>
      </select>}>
      <p className="fine">Computed from the same simulated demand model as the server, using your current stations, live competitor routes, your fleet's range and the airports your company level can open.</p>
      <table className="table compact">
        <tbody>
          {list.map((p, i) => (
            <tr key={i} className="clickable" onClick={() => mode !== 'hub' && onPick(p.a.id, p.b.id)}>
              <td><strong>{p.a.iata ?? p.a.icao}{mode !== 'hub' && ` → ${p.b.iata ?? p.b.icao}`}</strong><div className="fine">{p.note}</div></td>
              {mode !== 'hub' && <td className="right">{Math.round(p.km)} km</td>}
              <td className="right">{Math.round(p.demand)} pax/day</td>
              {mode !== 'hub' && <td className="right">{p.comp ? <Badge tone="warn">{p.comp} rival</Badge> : <Badge tone="good">open</Badge>}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {!list.length && <Empty>No candidates yet - open more stations.</Empty>}
    </Card>
  );
}
