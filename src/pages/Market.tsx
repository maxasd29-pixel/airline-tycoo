import { useMemo, useState } from 'react';
import { useGame } from '../state/GameContext';
import { supabase } from '../lib/supabase';
import { airport, airportLabel } from '../lib/airports';
import { CATEGORY_LABEL, MODELS, fuelEfficiency, model } from '../lib/models';
import { kg, money, num, uuid } from '../lib/format';
import { aircraftValueCents, type AircraftModel } from '../engine/flight';
import { gameTimeAt } from '../engine/clock';
import { AircraftSide } from '../components/AircraftArt';
import { Badge, Card, Empty, ErrorText, Modal, useAsync } from '../components/ui';
import type { Listing } from '../lib/types';

interface Offer {
  key: string;
  m: AircraftModel;
  listing?: Listing;
  builtYear: number;
  hours: number;
  cycles: number;
  condition: number;
  price: number;
  lease: number;
  deliveryGameHours: number;
}

export default function Market() {
  const g = useGame();
  const [tab, setTab] = useState<'used' | 'new' | 'acmi'>('used');
  const [acmiModel, setAcmiModel] = useState<AircraftModel | null>(null);
  const [cat, setCat] = useState('');
  const [onlyUnlocked, setOnlyUnlocked] = useState(false);
  const [compare, setCompare] = useState<string[]>([]);
  const [buying, setBuying] = useState<Offer | null>(null);
  const year = g.anchor ? new Date(gameTimeAt(g.anchor, g.nowMs())).getUTCFullYear() : 2026;
  const listings = useAsync(async () => {
    const { data, error } = await supabase.from('market_listings').select('*').eq('world_id', g.worldId).is('sold_to_airline_id', null).order('price_cents');
    if (error) throw error;
    return (data as Listing[]) ?? [];
  }, [g.worldId, g.versions.market]);
  const level = g.airline?.level ?? 1;

  const offers: Offer[] = useMemo(() => {
    if (tab === 'new') {
      return MODELS.filter((m) => m.production_status === 'in_production').map((m) => {
        const price = aircraftValueCents(m, g.settings, year, year, 100);
        return { key: `new-${m.id}`, m, builtYear: year, hours: 0, cycles: 0, condition: 100, price, lease: Math.round(price * g.settings.lease_rate_monthly), deliveryGameHours: 96 };
      });
    }
    return (listings.data ?? []).map((l) => ({ key: l.id, m: model(l.model_id)!, listing: l, builtYear: l.built_year, hours: l.flight_hours, cycles: l.flight_cycles,
      condition: Number(l.condition_pct), price: l.price_cents, lease: l.lease_monthly_cents, deliveryGameHours: l.delivery_game_hours })).filter((o) => o.m);
  }, [tab, listings.data, g.settings, year]);
  const shown = offers.filter((o) => (!cat || o.m.category === cat) && (!onlyUnlocked || o.m.unlock_level <= level));
  const cmp = offers.filter((o) => compare.includes(o.key));

  return (
    <div className="page">
      <Card title="Aircraft marketplace" actions={
        <div className="row gap wrap">
          <button className={tab === 'used' ? 'primary small' : 'small'} onClick={() => setTab('used')}>Used & lease ({listings.data?.length ?? 0})</button>
          <button className={tab === 'new' ? 'primary small' : 'small'} onClick={() => setTab('new')}>New from manufacturer</button>
          <button className={tab === 'acmi' ? 'primary small' : 'small'} onClick={() => setTab('acmi')}>Short-term (ACMI)</button>
          <select value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">All categories</option>{Object.entries(CATEGORY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <label className="check"><input type="checkbox" checked={onlyUnlocked} onChange={(e) => setOnlyUnlocked(e.target.checked)} /> Only unlocked (level {level})</label>
          {compare.length > 0 && <button className="small" onClick={() => setCompare([])}>Clear compare ({compare.length})</button>}
        </div>}>
        <p className="fine">
          Specifications are real-world reference values (rounded, labelled configuration). Prices, lease rates, maintenance costs and unlock levels are simulated
          for gameplay. Used listings are unique: the first airline to buy one gets it. {tab === 'used' ? 'The used market refreshes as listings sell or expire.' : ''}
        </p>
        {tab === 'acmi' && (
          <p className="small">
            <strong>ACMI wet lease</strong> = Aircraft, Crew, Maintenance and Insurance. Rent a crewed aircraft for 3–30 game days, paid up front. Flights only pay fuel,
            landing and handling, and the aircraft goes back automatically at the end. You may wet-lease types up to one company level above yours. A good way to try a type before buying.
            Cabin layouts and interiors are changed from each aircraft's Fleet page.
          </p>
        )}
        <ErrorText error={listings.error} />
        {tab === 'acmi' ? <AcmiGrid level={level} cat={cat} onPick={setAcmiModel} /> : <>
        {cmp.length > 1 && <CompareTable offers={cmp} />}
        <div className="market-grid">
          {shown.map((o) => {
            const locked = o.m.unlock_level > level;
            return (
              <div key={o.key} className={`listing ${locked ? 'locked' : ''}`}>
                <AircraftSide silhouette={o.m.silhouette} primary={g.airline?.color_primary} />
                <div className="row between"><strong>{o.m.manufacturer} {o.m.model}</strong><Badge>{CATEGORY_LABEL[o.m.category]}</Badge></div>
                <div className="muted small">{o.m.reference_config}</div>
                <dl className="kv small">
                  <dt>Built / age</dt><dd>{o.builtYear} ({year - o.builtYear}y)</dd>
                  <dt>Hours / cycles</dt><dd>{num(o.hours)} / {num(o.cycles)}</dd>
                  <dt>Condition</dt><dd>{o.condition.toFixed(0)}%</dd>
                  <dt>Seats / cargo</dt><dd>{o.m.seats || '-'} / {kg(o.m.cargo_kg)}</dd>
                  <dt>Range / speed</dt><dd>{num(o.m.range_km)} km / {o.m.cruise_kmh} km/h</dd>
                  <dt>Fuel efficiency</dt><dd>{fuelEfficiency(o.m)}</dd>
                  <dt>Est. maintenance</dt><dd>{money(o.m.mx_cost_bh_usd * 100 * (1 + (100 - o.condition) / 200))}/block hr</dd>
                  <dt>Delivery</dt><dd>{Math.round(o.deliveryGameHours / 24 * 10) / 10} game days</dd>
                </dl>
                <div className="price-row">
                  <div><div className="fine">Buy</div><strong>{money(o.price, { compact: true })}</strong></div>
                  <div><div className="fine">Lease / game month</div><strong>{money(o.lease, { compact: true })}</strong></div>
                </div>
                <div className="row gap">
                  <button className="primary small" disabled={locked} onClick={() => setBuying(o)}>{locked ? `Unlocks at level ${o.m.unlock_level}` : 'Buy or lease'}</button>
                  <label className="check small"><input type="checkbox" checked={compare.includes(o.key)} onChange={(e) => setCompare(e.target.checked ? [...compare, o.key].slice(-3) : compare.filter((k) => k !== o.key))} /> compare</label>
                </div>
              </div>
            );
          })}
        </div>
        {!shown.length && <Empty>Nothing matches. {tab === 'used' && 'New used listings appear regularly.'}</Empty>}
        </>}
      </Card>
      {buying && <BuyModal offer={buying} onClose={() => setBuying(null)} />}
      {acmiModel && <AcmiModal m={acmiModel} onClose={() => setAcmiModel(null)} />}
    </div>
  );
}

function CompareTable({ offers }: { offers: Offer[] }) {
  const rows: [string, (o: Offer) => string][] = [
    ['Seats', (o) => String(o.m.seats)], ['Cargo', (o) => kg(o.m.cargo_kg)], ['Range', (o) => `${num(o.m.range_km)} km`],
    ['Cruise', (o) => `${o.m.cruise_kmh} km/h`], ['Fuel burn', (o) => `${num(o.m.fuel_kg_h)} kg/h`], ['Efficiency', (o) => fuelEfficiency(o.m)],
    ['Compatibility class', (o) => String(o.m.runway_class)], ['Turnaround', (o) => `${o.m.turnaround_min} game min`],
    ['Crew', (o) => `${o.m.crew_cockpit} + ${o.m.crew_cabin}`], ['Price', (o) => money(o.price)], ['Lease / month', (o) => money(o.lease)],
  ];
  return (
    <table className="table compact compare">
      <thead><tr><th />{offers.map((o) => <th key={o.key}>{o.m.model}</th>)}</tr></thead>
      <tbody>{rows.map(([label, f]) => <tr key={label}><td className="muted">{label}</td>{offers.map((o) => <td key={o.key}>{f(o)}</td>)}</tr>)}</tbody>
    </table>
  );
}

function BuyModal({ offer, onClose }: { offer: Offer; onClose: () => void }) {
  const g = useGame();
  const stations = [...g.myAccess].map((id) => airport(id)).filter((a) => a && a.cls >= offer.m.runway_class);
  const [where, setWhere] = useState<number | ''>(stations.find((s) => s!.id === g.airline?.hq_airport_id)?.id ?? stations[0]?.id ?? '');
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cash = Number(g.finances?.cash_cents ?? 0);
  const go = async (mode: 'buy' | 'lease') => {
    setBusy(true); setErr(null);
    try {
      const r: any = await g.call('acquire_aircraft', { p_airline: g.airlineId, p_listing: offer.listing?.id ?? null, p_model: offer.listing ? null : offer.m.id,
        p_mode: mode, p_delivery_airport: where, p_request: uuid() });
      setDone(`${r.registration} ${mode === 'buy' ? 'purchased' : 'leased'} - delivery to ${airportLabel(Number(where))} in progress.`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`${offer.m.manufacturer} ${offer.m.model}`}>
      {done ? <><div className="ok">{done}</div><button onClick={onClose}>Close</button></> : (
        <>
          <label>Deliver to (must handle compatibility class {offer.m.runway_class})
            <select value={where} onChange={(e) => setWhere(Number(e.target.value))}>
              {stations.map((s) => <option key={s!.id} value={s!.id}>{s!.iata ?? s!.icao} · {s!.name}</option>)}
            </select>
          </label>
          {!stations.length && <div className="error">None of your airports can handle this aircraft type yet.</div>}
          <div className="grid2">
            <div className="card inset">
              <h4>Buy</h4>
              <p><strong>{money(offer.price)}</strong> paid now (capital expenditure; the aircraft becomes an asset in your fleet value).</p>
              <button className="primary" disabled={busy || !where || cash < offer.price} onClick={() => go('buy')}>{cash < offer.price ? 'Not enough cash' : 'Buy'}</button>
            </div>
            <div className="card inset">
              <h4>Operating lease</h4>
              <p><strong>{money(offer.lease)}</strong> per game month (every 30 game days), first payment now. Return any time when idle.</p>
              <button disabled={busy || !where || cash < offer.lease * 2} onClick={() => go('lease')}>{cash < offer.lease * 2 ? 'Need 2 months of cash' : 'Lease'}</button>
            </div>
          </div>
          <p className="fine">Need more capital? Loans are available on the Finance page.</p>
          <ErrorText error={err} />
        </>
      )}
    </Modal>
  );
}

function AcmiGrid({ level, cat, onPick }: { level: number; cat: string; onPick: (m: AircraftModel) => void }) {
  const g = useGame();
  const list = MODELS.filter((m) => m.unlock_level <= level + 1 && (!cat || m.category === cat)).sort((a, b) => a.unlock_level - b.unlock_level || a.seats - b.seats);
  return (
    <div className="market-grid">
      {list.map((m) => (
        <div key={m.id} className="listing">
          <AircraftSide silhouette={m.silhouette} primary={g.airline?.color_primary} />
          <div className="row between"><strong>{m.manufacturer} {m.model}</strong><Badge>{CATEGORY_LABEL[m.category]}</Badge></div>
          <dl className="kv small">
            <dt>Seats / cargo</dt><dd>{m.seats || '-'} / {kg(m.cargo_kg)}</dd>
            <dt>Range / speed</dt><dd>{num(m.range_km)} km / {m.cruise_kmh} km/h</dd>
            <dt>Unlock level</dt><dd>{m.unlock_level}{m.unlock_level > level ? ' (preview: one above yours)' : ''}</dd>
          </dl>
          <button className="primary small" onClick={() => onPick(m)}>Wet-lease…</button>
        </div>
      ))}
    </div>
  );
}

function AcmiModal({ m, onClose }: { m: AircraftModel; onClose: () => void }) {
  const g = useGame();
  const [days, setDays] = useState(7);
  const stations = [...g.myAccess].map((id) => airport(id)).filter((a) => a && a.cls >= m.runway_class);
  const [where, setWhere] = useState<number | ''>(stations.find((s) => s!.id === g.airline?.hq_airport_id)?.id ?? stations[0]?.id ?? '');
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const quote = useAsync(async () => {
    const { data, error } = await supabase.rpc('acmi_quote', { p_airline: g.airlineId, p_model: m.id, p_days: days });
    if (error) throw error;
    return data as any;
  }, [m.id, days]);
  const cash = Number(g.finances?.cash_cents ?? 0);
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const r: any = await g.call('acmi_lease', { p_airline: g.airlineId, p_model: m.id, p_days: days, p_airport: where, p_request: uuid() });
      setDone(`${r.registration} is on its way to ${airportLabel(Number(where))} (about 6 game hours) and is yours for ${days} game days.`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Wet-lease ${m.manufacturer} ${m.model}`}>
      {done ? <><div className="ok">{done}</div><button onClick={onClose}>Close</button></> : (
        <>
          <label>Term
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {[3, 7, 14, 30].map((d) => <option key={d} value={d}>{d} game days ({(d * 1440 / g.settings.sim_speed / 60).toFixed(0)} real hours)</option>)}
            </select>
          </label>
          <label>Deliver to (must handle compatibility class {m.runway_class})
            <select value={where} onChange={(e) => setWhere(Number(e.target.value))}>
              {stations.map((s) => <option key={s!.id} value={s!.id}>{s!.iata ?? s!.icao} · {s!.name}</option>)}
            </select>
          </label>
          {!stations.length && <div className="error">None of your airports can handle this aircraft type yet.</div>}
          <ErrorText error={quote.error} />
          {quote.data && (
            <p>
              <strong>{money(quote.data.daily_cents)}</strong> per game day · <strong>{money(quote.data.total_cents)}</strong> total, paid now.
              <br /><span className="fine">{quote.data.note}</span>
            </p>
          )}
          <button className="primary" disabled={busy || !where || !quote.data?.allowed || cash < (quote.data?.total_cents ?? Infinity)} onClick={go}>
            {!quote.data?.allowed ? `Needs company level ${m.unlock_level - 1}` : cash < (quote.data?.total_cents ?? 0) ? 'Not enough cash' : 'Wet-lease now'}
          </button>
          <ErrorText error={err} />
        </>
      )}
    </Modal>
  );
}
