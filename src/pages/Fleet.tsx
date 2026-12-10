import { useMemo, useState } from 'react';
import { useGame, useServerNow } from '../state/GameContext';
import { supabase } from '../lib/supabase';
import { airportLabel } from '../lib/airports';
import { CATEGORY_LABEL, model, modelName } from '../lib/models';
import { kg, money, num, uuid } from '../lib/format';
import { navigate } from '../lib/router';
import { aircraftValueCents } from '../engine/flight';
import { formatDuration, gameTimeAt } from '../engine/clock';
import { AircraftSide, AircraftTop } from '../components/AircraftArt';
import { Badge, Bar, Card, Empty, ErrorText, useAsync } from '../components/ui';
import type { Aircraft, Flight } from '../lib/types';

type SortKey = 'registration' | 'model' | 'age' | 'condition' | 'location' | 'status' | 'profit' | 'mx';

export default function Fleet({ sub }: { sub?: string }) {
  if (sub) return <AircraftDetail id={sub} />;
  return <FleetList />;
}

function FleetList() {
  const g = useGame();
  const [sort, setSort] = useState<SortKey>('registration');
  const [filter, setFilter] = useState({ model: '', status: '', ownership: '', q: '' });
  const fin = useAsync(async () => {
    const { data } = await supabase.from('aircraft_financials').select('*').eq('airline_id', g.airlineId!);
    return new Map(((data as any[]) ?? []).map((r) => [r.aircraft_id, r]));
  }, [g.airlineId, g.versions.ledger]);
  const year = g.anchor ? new Date(gameTimeAt(g.anchor, g.nowMs())).getUTCFullYear() : 2026;
  const rows = useMemo(() => {
    const list = g.myAircraft.filter((a) =>
      (!filter.model || a.model_id === filter.model) && (!filter.status || a.status === filter.status) &&
      (!filter.ownership || a.ownership === filter.ownership) &&
      (!filter.q || `${a.registration} ${a.nickname ?? ''} ${airportLabel(a.location_airport_id)}`.toLowerCase().includes(filter.q.toLowerCase())));
    const profit = (a: Aircraft) => { const f = fin.data?.get(a.id); return f ? f.lifetime_revenue_cents - f.lifetime_cost_cents : 0; };
    const mxp = (a: Aircraft) => a.hours_since_check / (model(a.model_id)?.mx_interval_h ?? 1);
    const key: Record<SortKey, (a: Aircraft) => string | number> = {
      registration: (a) => a.registration, model: (a) => modelName(a.model_id), age: (a) => -a.built_year,
      condition: (a) => a.condition_pct, location: (a) => airportLabel(a.location_airport_id), status: (a) => a.status,
      profit: (a) => -profit(a), mx: (a) => -mxp(a),
    };
    return [...list].sort((x, y) => (key[sort](x) < key[sort](y) ? -1 : key[sort](x) > key[sort](y) ? 1 : 0));
  }, [g.myAircraft, filter, sort, fin.data]);
  const models = [...new Set(g.myAircraft.map((a) => a.model_id))];
  const th = (k: SortKey, label: string) => <th className={`sortable ${sort === k ? 'on' : ''}`} onClick={() => setSort(k)}>{label}</th>;
  return (
    <div className="page">
      <Card title={`Fleet (${g.myAircraft.length})`} actions={<a href={`#/world/${g.worldId}/market`}>Buy or lease aircraft</a>}>
        <div className="row gap wrap filters">
          <input placeholder="Search registration, name, airport" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} />
          <select value={filter.model} onChange={(e) => setFilter({ ...filter, model: e.target.value })}>
            <option value="">All models</option>{models.map((m) => <option key={m} value={m}>{modelName(m)}</option>)}
          </select>
          <select value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}>
            <option value="">Any status</option>{['idle', 'flying', 'maintenance', 'delivery'].map((s) => <option key={s}>{s}</option>)}
          </select>
          <select value={filter.ownership} onChange={(e) => setFilter({ ...filter, ownership: e.target.value })}>
            <option value="">Owned & leased</option><option value="owned">Owned</option><option value="leased">Leased</option>
          </select>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th />{th('registration', 'Registration')}{th('model', 'Model')}{th('age', 'Built')}{th('condition', 'Condition')}{th('location', 'Location')}{th('status', 'Status')}<th>Route</th>{th('mx', 'Maintenance')}{th('profit', 'Lifetime profit')}<th>Ownership</th></tr></thead>
            <tbody>
              {rows.map((a) => {
                const m = model(a.model_id)!;
                const f = fin.data?.get(a.id);
                const mxp = a.hours_since_check / m.mx_interval_h;
                const fl = g.flights.find((x) => x.aircraft_id === a.id);
                return (
                  <tr key={a.id} className="clickable" onClick={() => navigate(`/world/${g.worldId}/fleet/${a.id}`)}>
                    <td><AircraftTop silhouette={m.silhouette} color={a.livery?.primary ?? g.airline?.color_primary} size={22} /></td>
                    <td><strong>{a.registration}</strong>{a.nickname && <div className="fine">{a.nickname}</div>}</td>
                    <td>{m.manufacturer} {m.model}<div className="fine">{CATEGORY_LABEL[m.category]}</div></td>
                    <td>{a.built_year} <span className="fine">({year - a.built_year}y)</span></td>
                    <td>{Number(a.condition_pct).toFixed(0)}%</td>
                    <td>{fl ? `${airportLabel(fl.origin_id)} → ${airportLabel(fl.dest_id)}` : airportLabel(a.location_airport_id)}</td>
                    <td><Badge tone={a.status === 'flying' ? 'info' : a.status === 'idle' ? 'good' : 'warn'}>{a.status}</Badge></td>
                    <td>{a.route_id ? (() => { const r = g.routes.find((x) => x.id === a.route_id); return r ? `${airportLabel(r.origin_id)}-${airportLabel(r.dest_id)}` : 'route'; })() : '-'}</td>
                    <td><Badge tone={mxp >= 1.2 ? 'bad' : mxp >= 0.8 ? 'warn' : 'muted'}>{mxp >= 1.2 ? 'GROUNDED' : `${Math.round(mxp * 100)}% of interval`}</Badge></td>
                    <td className={f && f.lifetime_revenue_cents - f.lifetime_cost_cents < 0 ? 'neg' : 'pos'}>{f ? money(f.lifetime_revenue_cents - f.lifetime_cost_cents, { compact: true }) : '-'}</td>
                    <td>{a.ownership}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!rows.length && <Empty>No aircraft match.</Empty>}
      </Card>
    </div>
  );
}

function AircraftDetail({ id }: { id: string }) {
  const g = useGame();
  const now = useServerNow(1000);
  const ac = g.myAircraft.find((a) => a.id === id);
  const [nick, setNick] = useState('');
  const [reg, setReg] = useState('');
  const [color, setColor] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fin = useAsync(async () => {
    const { data } = await supabase.from('aircraft_financials').select('*').eq('aircraft_id', id).maybeSingle();
    return data as any;
  }, [id, g.versions.ledger]);
  const flights = useAsync(async () => {
    const { data } = await supabase.from('flights').select('*').eq('aircraft_id', id).order('depart_at', { ascending: false }).limit(15);
    return (data as Flight[]) ?? [];
  }, [id, g.versions.ledger]);
  const mx = useAsync(async () => {
    const { data } = await supabase.from('maintenance_records').select('*').eq('aircraft_id', id).order('started_at', { ascending: false }).limit(5);
    return (data as any[]) ?? [];
  }, [id, g.versions.ledger]);
  if (!ac) return <div className="page"><Empty>Aircraft not found (sold or returned).</Empty><a href={`#/world/${g.worldId}/fleet`}>Back to fleet</a></div>;
  const m = model(ac.model_id)!;
  const year = g.anchor ? new Date(gameTimeAt(g.anchor, now)).getUTCFullYear() : 2026;
  const value = aircraftValueCents(m, g.settings, ac.built_year, year, Number(ac.condition_pct));
  const mxp = ac.hours_since_check / m.mx_interval_h;
  const run = async (fn: string, args: Record<string, unknown>, after?: () => void) => {
    setBusy(true); setErr(null);
    try { await g.call(fn, args); after?.(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="page">
      <a href={`#/world/${g.worldId}/fleet`}>← Fleet</a>
      <div className="grid2">
        <Card title={<>{ac.registration} <span className="muted">{m.manufacturer} {m.model}</span></>}>
          <AircraftSide silhouette={m.silhouette} primary={ac.livery?.primary ?? g.airline?.color_primary} registration={ac.registration} />
          <dl className="kv">
            <dt>Status</dt><dd>{ac.status}{ac.status !== 'idle' || Date.parse(ac.available_at) > now ? ` · available in ${formatDuration(Date.parse(ac.available_at) - now)}` : ''}</dd>
            <dt>Location</dt><dd>{airportLabel(ac.location_airport_id)}</dd>
            <dt>Configuration</dt><dd>{ac.seats} seats · {kg(ac.cargo_kg)} cargo · {m.reference_config}</dd>
            <dt>Built</dt><dd>{ac.built_year} · {num(ac.total_hours, 0)} flight hours · {num(ac.total_cycles)} cycles</dd>
            <dt>Condition</dt><dd>{Number(ac.condition_pct).toFixed(1)}%</dd>
            <dt>Ownership</dt><dd>{ac.ownership}</dd>
            <dt>Estimated market value</dt><dd>{money(value)} <span className="fine">(sale returns 90%)</span></dd>
            <dt>Lifetime revenue</dt><dd>{money(fin.data?.lifetime_revenue_cents)}</dd>
            <dt>Lifetime operating cost</dt><dd>{money(fin.data?.lifetime_cost_cents)}</dd>
            <dt>Acquisition</dt><dd>{money(fin.data?.acquisition_cents)}</dd>
          </dl>
        </Card>
        <Card title="Maintenance">
          <div className="row between small"><span>Hours since last check</span><span>{num(ac.hours_since_check, 1)} / {m.mx_interval_h} h</span></div>
          <Bar value={ac.hours_since_check} max={m.mx_interval_h} color={mxp >= 1.2 ? 'var(--bad)' : mxp >= 0.8 ? 'var(--warn)' : undefined} />
          <p className="fine">
            Warning at 80%. Above 120% the aircraft is grounded until checked. A check takes {m.mx_downtime_h} game hours and restores condition. Scheduled routes
            with auto-maintenance handle this automatically. Reliability rating {Math.round(m.reliability * 100)}% (simulated).
          </p>
          <button disabled={busy || ac.status !== 'idle'} onClick={() => run('start_maintenance', { p_airline: g.airlineId, p_aircraft: ac.id, p_request: uuid() })}>Start maintenance check now</button>
          <table className="table compact">
            <tbody>{mx.data?.map((r) => <tr key={r.id}><td>{r.check_type}</td><td>{num(r.hours_at_check)} h</td><td className="right">{money(r.cost_cents)}</td></tr>)}</tbody>
          </table>
          <h4>Identity & livery</h4>
          <div className="grid2">
            <label>Name<input placeholder={ac.nickname ?? 'e.g. Spirit of Charlotte'} value={nick} onChange={(e) => setNick(e.target.value)} /></label>
            <label>Registration<input placeholder={ac.registration} value={reg} onChange={(e) => setReg(e.target.value.toUpperCase())} /></label>
          </div>
          <label className="row gap">Livery colour <input type="color" value={color || ac.livery?.primary || g.airline?.color_primary || '#38bdf8'} onChange={(e) => setColor(e.target.value)} /></label>
          <button disabled={busy} onClick={() => run('update_aircraft', { p_airline: g.airlineId, p_aircraft: ac.id, p_nickname: nick || null, p_registration: reg || null,
            p_livery: color ? { ...ac.livery, primary: color } : null }, () => { setNick(''); setReg(''); })}>Save identity</button>
          <h4>Disposal</h4>
          <button className="danger" disabled={busy || ac.status !== 'idle' || !!ac.route_id}
            onClick={() => confirm(ac.ownership === 'leased' ? `Return ${ac.registration} to the lessor?` : `Sell ${ac.registration} for about ${money(value * 0.9)}?`) &&
              run('sell_aircraft', { p_airline: g.airlineId, p_aircraft: ac.id, p_request: uuid() }, () => navigate(`/world/${g.worldId}/fleet`))}>
            {ac.ownership === 'leased' ? 'Return leased aircraft' : 'Sell aircraft'}
          </button>
          {ac.route_id && <p className="fine">Remove it from its scheduled route before selling.</p>}
          <ErrorText error={err} />
        </Card>
      </div>
      <Card title="Recent flights">
        <table className="table compact">
          <thead><tr><th>Route</th><th>Type</th><th>Load</th><th>Status</th><th className="right">Distance</th></tr></thead>
          <tbody>{flights.data?.map((f) => (
            <tr key={f.id}><td>{airportLabel(f.origin_id)} → {airportLabel(f.dest_id)}</td><td>{f.kind}</td><td>{f.pax} pax · {kg(f.cargo_kg)}</td><td>{f.status}</td><td className="right">{Math.round(f.distance_km)} km</td></tr>
          ))}</tbody>
        </table>
      </Card>
      <p className="fine">Aircraft transfers between bases and cabin reconfiguration are Phase 3 features (not built yet); reposition aircraft with an empty flight from Dispatch.</p>
    </div>
  );
}
