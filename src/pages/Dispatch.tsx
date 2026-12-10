import { useEffect, useMemo, useState } from 'react';
import { useGame, useServerNow } from '../state/GameContext';
import { supabase } from '../lib/supabase';
import { airport, airportLabel, ensureAirports } from '../lib/airports';
import { model } from '../lib/models';
import { kg, money, titleCase, uuid } from '../lib/format';
import { queryParam } from '../lib/router';
import { distanceKm } from '../engine/geo';
import { flightQuote, maxRangeKm, loadFraction, qualifiesForConsolidation, realSeconds, downgradedJobs, PAX_CLASS_FACTOR } from '../engine/flight';
import { formatDuration } from '../engine/clock';
import { Badge, Bar, Card, Empty, ErrorText, useAsync } from '../components/ui';
import { AircraftTop } from '../components/AircraftArt';
import type { Aircraft, Job } from '../lib/types';

const CLASS_TONE: Record<string, 'muted' | 'info' | 'good' | 'warn'> = { economy: 'muted', premium_economy: 'info', business: 'good', first: 'warn' };

export default function Dispatch() {
  const g = useGame();
  const now = useServerNow(1000);
  const mine = g.myAircraft.filter((a) => a.status !== 'delivery');
  const [airportId, setAirportId] = useState<number | null>(() => {
    const p = queryParam('airport');
    return p ? Number(p) : (mine.find((a) => a.status === 'idle')?.location_airport_id ?? g.airline?.hq_airport_id ?? null);
  });
  const [acId, setAcId] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [dest, setDest] = useState<number | null>(null);
  const [filterDest, setFilterDest] = useState<'all' | number>('all');
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const here = mine.filter((a) => a.location_airport_id === airportId && a.status !== 'flying');
  const ac: Aircraft | undefined = mine.find((a) => a.id === acId) ?? here.find((a) => a.status === 'idle' && !a.route_id);
  const m = model(ac?.model_id);

  const jobsQ = useAsync(async () => {
    if (!airportId) return [] as Job[];
    const { data, error } = await supabase.rpc('get_airport_jobs', { p_world: g.worldId, p_airport: airportId });
    if (error) throw error;
    const rows = (data as Job[]) ?? [];
    await ensureAirports(rows.map((j) => j.dest_id));
    return rows;
  }, [airportId, g.versions.jobs]);
  const jobs = jobsQ.data ?? [];

  useEffect(() => { setSel(new Set()); setDest(null); }, [airportId, ac?.id]);
  useEffect(() => {
    // drop selections that are no longer available (another airline took them)
    setSel((s) => new Set([...s].filter((id) => jobs.some((j) => j.id === id))));
  }, [jobs]);

  const selected = jobs.filter((j) => sel.has(j.id));
  const pax = selected.reduce((a, j) => a + (j.kind === 'pax' ? j.quantity : 0), 0);
  const cargo = selected.reduce((a, j) => a + (j.kind === 'cargo' ? j.weight_kg : 0), 0);
  const origin = airport(airportId);

  const destinations = useMemo(() => {
    if (!origin || !m || !ac) return [];
    const load = loadFraction(ac.seats, ac.cargo_kg, pax, cargo);
    return [...g.myAccess].filter((id) => id !== airportId).map((id) => {
      const d = airport(id)!;
      if (!d) return null;
      const km = distanceKm(origin.lat, origin.lon, d.lat, d.lon);
      const finals = selected.filter((j) => j.dest_id === id);
      const waiting = jobs.filter((j) => j.dest_id === id);
      return { id, d, km, inRange: km <= maxRangeKm(m, load), runwayOk: m.runway_class <= d.cls, finals: finals.length, waiting: waiting.length,
        payout: waiting.reduce((a, j) => a + j.payout_cents, 0) };
    }).filter(Boolean).sort((a, b) => b!.finals - a!.finals || b!.waiting - a!.waiting || a!.km - b!.km) as any[];
  }, [g.myAccess, airportId, origin, m, ac, pax, cargo, selected, jobs]);

  const destInfo = destinations.find((d) => d.id === dest);
  const quote = useMemo(() => {
    if (!m || !ac || !destInfo || !origin) return null;
    const raw = flightQuote(m, g.settings, destInfo.km, pax, cargo, ac.seats, ac.cargo_kg, origin.tier, destInfo.d.tier, Number(ac.condition_pct), selected.length ? 'manual' : 'reposition');
    // ACMI (wet lease): crew and maintenance are included in the lease
    const q = ac.ownership === 'acmi'
      ? { ...raw, crew_cents: 0, maintenance_cents: 0, total_cents: raw.total_cents - raw.crew_cents - raw.maintenance_cents }
      : raw;
    const finals = selected.filter((j) => j.dest_id === dest);
    const cons = qualifiesForConsolidation(selected, dest!, ac.seats, ac.cargo_kg);
    const down = downgradedJobs(selected, { pe: ac.seats_pe ?? 0, j: ac.seats_j ?? 0, f: ac.seats_f ?? 0 });
    const interior = 1 + 0.04 * (ac.interior_level ?? 0);
    const rev = Math.round(finals.reduce((a, j) => {
      const factor = down.has(j.id) ? 1 / (PAX_CLASS_FACTOR[j.pax_class ?? 'economy'] ?? 1) : 1;
      return a + j.payout_cents * factor * (j.kind === 'pax' ? interior : 1);
    }, 0) * (cons ? 1 + Number(g.settings.consolidation_bonus) : 1));
    return { q, rev, cons, connecting: selected.length - finals.length, downgraded: selected.filter((j) => down.has(j.id)) };
  }, [m, ac, destInfo, origin, pax, cargo, selected, dest, g.settings]);

  const toggle = (j: Job) => {
    const s = new Set(sel);
    if (s.has(j.id)) s.delete(j.id);
    else s.add(j.id);
    setSel(s);
  };
  const autoFill = () => {
    if (!ac || !dest) return;
    const pool = jobs.filter((j) => j.dest_id === dest).sort((a, b) => b.payout_cents / Math.max(1, a.kind === 'pax' ? a.quantity : a.weight_kg / 100) - a.payout_cents / Math.max(1, b.kind === 'pax' ? b.quantity : b.weight_kg / 100));
    const s = new Set<number>();
    let p = 0, c = 0;
    for (const j of pool) {
      if (j.kind === 'pax' && p + j.quantity <= ac.seats) { s.add(j.id); p += j.quantity; }
      if (j.kind === 'cargo' && c + j.weight_kg <= ac.cargo_kg) { s.add(j.id); c += j.weight_kg; }
    }
    setSel(s);
  };
  const dispatch = async () => {
    if (!ac || !dest) return;
    setBusy(true); setErr(null); setOk(null);
    try {
      const r: any = await g.call('dispatch_flight', { p_airline: g.airlineId, p_aircraft: ac.id, p_dest: dest, p_job_ids: [...sel], p_request: uuid() });
      setOk(`${ac.registration} departed for ${airportLabel(dest)} - arrives in ${formatDuration(Date.parse(r.arrive_at) - g.nowMs())}${r.consolidated ? ' · consolidation bonus!' : ''}`);
      setSel(new Set()); setDest(null); setAcId(null);
    } catch (e: any) {
      setErr(e.message);
      jobsQ.reload();
    } finally {
      setBusy(false);
    }
  };

  const groups = useMemo(() => {
    const m2 = new Map<number, Aircraft[]>();
    mine.forEach((a) => {
      if (a.status === 'flying') return;
      const k = Number(a.location_airport_id);
      m2.set(k, [...(m2.get(k) ?? []), a]);
    });
    return [...m2.entries()];
  }, [mine]);

  // Only jobs heading to airports you have unlocked (plus your own connecting passengers)
  const usable = jobs.filter((j) => j.status === 'held' || g.myAccess.has(j.dest_id));
  const hiddenCount = jobs.length - usable.length;
  const shownJobs = usable.filter((j) => filterDest === 'all' || j.dest_id === filterDest);
  const acReady = ac && ac.status === 'idle' && !ac.route_id && Date.parse(ac.available_at) <= now;
  const overdue = ac && m && ac.ownership !== 'acmi' && ac.hours_since_check >= m.mx_interval_h * 1.2;

  return (
    <div className="page dispatch">
      <Card title="Aircraft on the ground" className="dispatch-col">
        {!groups.length && <Empty>All aircraft are flying or awaiting delivery.</Empty>}
        {groups.map(([apId, list]) => (
          <div key={apId} className="group">
            <button className={`group-h ${apId === airportId ? 'on' : ''}`} onClick={() => { setAirportId(apId); setAcId(null); }}>
              {airportLabel(apId)} <span className="muted small">{airport(apId)?.city}</span>
            </button>
            {list.map((a) => {
              const mm = model(a.model_id);
              const wait = Date.parse(a.available_at) - now;
              return (
                <button key={a.id} className={`ac-row ${ac?.id === a.id ? 'on' : ''}`} onClick={() => { setAirportId(apId); setAcId(a.id); }}>
                  <AircraftTop silhouette={mm?.silhouette ?? 'narrowbody'} color={g.airline?.color_primary} size={22} />
                  <span><strong>{a.registration}</strong> <span className="muted small">{mm?.model}</span></span>
                  {a.route_id ? <Badge tone="info">route</Badge> : a.status === 'maintenance' ? <Badge tone="warn">mx {formatDuration(wait)}</Badge>
                    : wait > 0 ? <Badge>turnaround {formatDuration(wait)}</Badge> : <Badge tone="good">ready</Badge>}
                </button>
              );
            })}
          </div>
        ))}
        <p className="fine">Aircraft assigned to scheduled routes are flown automatically and cannot be dispatched by hand.</p>
      </Card>

      <Card title={<>Jobs at {airportLabel(airportId)} <span className="muted small">{origin?.name}</span></>}
        actions={<>
          <select value={String(filterDest)} onChange={(e) => setFilterDest(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
            <option value="all">All my destinations</option>
            {[...new Set(usable.map((j) => j.dest_id))].map((id) => <option key={id} value={id}>{airportLabel(id)}</option>)}
          </select>
          <button className="small" onClick={jobsQ.reload}>Refresh</button>
        </>}
        className="dispatch-col jobs-col">
        <ErrorText error={jobsQ.error} />
        {!jobsQ.loading && !usable.length && <Empty>No jobs to your airports right now. New passengers and cargo appear every 30 game minutes (about 2.5 real minutes), shared with other airlines.</Empty>}
        <table className="table compact jobs">
          <thead><tr><th /><th>Type</th><th>Load</th><th>To</th><th className="right">km</th><th className="right">Pays</th><th className="right">Expires</th></tr></thead>
          <tbody>
            {shownJobs.map((j) => {
              const inNet = g.myAccess.has(j.dest_id);
              const exp = Date.parse(j.expires_at) - now;
              return (
                <tr key={j.id} className={sel.has(j.id) ? 'on' : ''} onClick={() => toggle(j)}>
                  <td><input type="checkbox" readOnly checked={sel.has(j.id)} /></td>
                  <td>
                    {j.kind === 'pax' ? <Badge tone={CLASS_TONE[j.pax_class ?? 'economy']}>{titleCase(j.pax_class ?? '')}</Badge> : <Badge tone="warn">{titleCase(j.cargo_type ?? '')}</Badge>}
                    {j.status === 'held' && <Badge tone="info">connecting</Badge>}
                  </td>
                  <td>{j.kind === 'pax' ? `${j.quantity} pax` : kg(j.weight_kg)}</td>
                  <td title={airport(j.dest_id)?.name}><strong className={inNet ? 'pos' : ''}>{airportLabel(j.dest_id)}</strong></td>
                  <td className="right">{Math.round(j.distance_km).toLocaleString()}</td>
                  <td className="right">{money(j.payout_cents)}</td>
                  <td className={`right ${exp < 3600e3 ? 'neg' : ''}`}>{j.status === 'held' ? '-' : formatDuration(exp)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="fine">
          Only jobs going to airports you have unlocked are shown{hiddenCount > 0 ? ` (${hiddenCount} going to other airlines' airports are hidden)` : ''}.
          Payouts are for delivery to the final destination; jobs can connect through your other airports. Late deliveries pay 30% less.
          Premium passengers without a seat in their class fly in a lower cabin and pay the economy fare.
        </p>
      </Card>

      <Card title="Load & dispatch" className="dispatch-col">
        {!ac || !m ? <Empty>Select an aircraft on the ground.</Empty> : (
          <>
            <div className="row gap"><AircraftTop silhouette={m.silhouette} color={g.airline?.color_primary} size={36} />
              <div><strong>{ac.registration}</strong><div className="muted small">{m.manufacturer} {m.model} · class {m.runway_class}</div></div></div>
            <div className="cap">
              <div className="row between small"><span>Seats</span><span>{pax} / {ac.seats}</span></div>
              <Bar value={pax} max={ac.seats} color={pax > ac.seats ? 'var(--bad)' : undefined} />
              <div className="row between small"><span>Cargo</span><span>{kg(cargo)} / {kg(ac.cargo_kg)}</span></div>
              <Bar value={cargo} max={ac.cargo_kg} color={cargo > ac.cargo_kg ? 'var(--bad)' : undefined} />
              {(ac.seats_pe > 0 || ac.seats_j > 0 || ac.seats_f > 0) && (
                <div className="muted small">Cabin: {ac.seats_f ? `${ac.seats_f} F · ` : ''}{ac.seats_j ? `${ac.seats_j} J · ` : ''}{ac.seats_pe ? `${ac.seats_pe} PE · ` : ''}{ac.seats_y} Y</div>
              )}
              {ac.ownership === 'acmi' && <div className="muted small">ACMI wet lease: crew & maintenance included{ac.acmi_end_at ? ` · ends in ${formatDuration(Date.parse(ac.acmi_end_at) - now)}` : ''}</div>}
              <div className="muted small">Range {Math.round(maxRangeKm(m, loadFraction(ac.seats, ac.cargo_kg, pax, cargo))).toLocaleString()} km at this load</div>
            </div>
            <label>Destination
              <select value={dest ?? ''} onChange={(e) => setDest(e.target.value ? Number(e.target.value) : null)}>
                <option value="">Choose a destination in your network...</option>
                {destinations.map((d) => (
                  <option key={d.id} value={d.id} disabled={!d.inRange || !d.runwayOk}>
                    {airportLabel(d.id)} · {Math.round(d.km)} km · {d.finals ? `${d.finals} selected end here · ` : ''}{d.waiting} waiting{!d.runwayOk ? ' · incompatible' : !d.inRange ? ' · out of range' : ''}
                  </option>
                ))}
              </select>
            </label>
            {dest && <button className="small" onClick={autoFill}>Auto-load best jobs to {airportLabel(dest)}</button>}
            {quote && destInfo && (
              <div className="quote">
                <dl className="kv">
                  <dt>Distance</dt><dd>{Math.round(destInfo.km).toLocaleString()} km (great circle)</dd>
                  <dt>Block time</dt><dd>{Math.round(quote.q.block_min)} game min · {formatDuration(realSeconds(quote.q.block_min, g.settings.sim_speed) * 1000)} real</dd>
                  <dt>Revenue on arrival</dt><dd className="pos">{money(quote.rev)} {quote.cons && <Badge tone="good">+{Math.round(Number(g.settings.consolidation_bonus) * 100)}% consolidation</Badge>}</dd>
                  {quote.connecting > 0 && <><dt>Connecting jobs</dt><dd>{quote.connecting} (paid when delivered later)</dd></>}
                  {quote.downgraded.length > 0 && <><dt>Downgraded</dt><dd className="neg">{quote.downgraded.reduce((a, j) => a + j.quantity, 0)} premium pax pay economy fare (no seat in their class)</dd></>}
                  <dt>Fuel</dt><dd>{money(-quote.q.fuel_cents)} <span className="fine">{quote.q.fuel_kg} kg</span></dd>
                  <dt>Crew</dt><dd>{money(-quote.q.crew_cents)}</dd>
                  <dt>Maintenance reserve</dt><dd>{money(-quote.q.maintenance_cents)}</dd>
                  <dt>Landing + handling</dt><dd>{money(-(quote.q.landing_cents + quote.q.handling_cents))}</dd>
                  <dt>Estimated profit</dt><dd className={quote.rev - quote.q.total_cents >= 0 ? 'pos strong' : 'neg strong'}>{money(quote.rev - quote.q.total_cents, { sign: true })}</dd>
                </dl>
                <p className="fine">Costs are charged at departure; revenue when the aircraft lands. The server re-validates everything.</p>
              </div>
            )}
            {overdue && <div className="error">Grounded: maintenance overdue. Send it for maintenance from the Fleet page.</div>}
            <button className="primary big" disabled={busy || !acReady || !dest || !!overdue || pax > ac.seats || cargo > ac.cargo_kg || g.connection === 'offline'} onClick={dispatch}>
              {!acReady ? 'Aircraft not ready' : !dest ? 'Choose destination' : sel.size ? `Dispatch with ${sel.size} job(s)` : 'Reposition empty'}
            </button>
            <ErrorText error={err} />
            {ok && <div className="ok">{ok}</div>}
          </>
        )}
      </Card>
    </div>
  );
}
