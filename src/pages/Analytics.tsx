import { useMemo, useState } from 'react';
import { useGame } from '../state/GameContext';
import { supabase } from '../lib/supabase';
import { airportLabel, ensureAirports } from '../lib/airports';
import { modelName } from '../lib/models';
import { kg, money, num, pct } from '../lib/format';
import { gameTimeAt } from '../engine/clock';
import { Card, Empty, LineChart, Stat, useAsync } from '../components/ui';
import type { DailyStat } from '../lib/types';

const RANGES: [string, number | null][] = [['Today', 1], ['7 days', 7], ['30 days', 30], ['90 days', 90], ['Year', 365], ['All time', null]];

export default function Analytics() {
  const g = useGame();
  const [days, setDays] = useState<number | null>(30);
  const [custom, setCustom] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const today = g.anchor ? new Date(gameTimeAt(g.anchor, g.nowMs())).toISOString().slice(0, 10) : '2026-01-01';
  const from = custom.from || (days ? new Date(Date.parse(today) - (days - 1) * 86400e3).toISOString().slice(0, 10) : '1900-01-01');
  const to = custom.to || today;
  const stats = useAsync(async () => {
    const { data } = await supabase.from('daily_stats').select('*').eq('airline_id', g.airlineId!).gte('game_day', from).lte('game_day', to).order('game_day');
    return (data as DailyStat[]) ?? [];
  }, [g.airlineId, from, to, g.versions.ledger]);
  const sum = useAsync(async () => (await supabase.rpc('finance_summary', { p_airline: g.airlineId, p_days: custom.from ? null : days })).data as any, [g.airlineId, days, custom.from, g.versions.ledger]);
  const routes = useAsync(async () => {
    const { data } = await supabase.rpc('route_performance', { p_airline: g.airlineId, p_days: days ?? 36500 });
    const rows = (data as any[]) ?? [];
    await ensureAirports(rows.flatMap((r) => [r.origin_id, r.dest_id]));
    return rows;
  }, [g.airlineId, days, g.versions.ledger]);
  const airports = useAsync(async () => (await supabase.rpc('airport_performance', { p_airline: g.airlineId, p_days: days ?? 36500 })).data as any[], [g.airlineId, days, g.versions.ledger]);
  const acFin = useAsync(async () => ((await supabase.from('aircraft_financials').select('*').eq('airline_id', g.airlineId!)).data as any[]) ?? [], [g.airlineId, g.versions.ledger]);
  const ranking = useAsync(async () => ((await supabase.rpc('world_rankings', { p_world: g.worldId })).data as any[]) ?? [], [g.worldId]);

  const s = stats.data ?? [];
  const tot = useMemo(() => s.reduce((a, d) => ({
    rev: a.rev + d.revenue_cents, opex: a.opex + d.opex_cents, flights: a.flights + d.flights, pax: a.pax + d.passengers,
    cargo: a.cargo + Number(d.cargo_kg), rpk: a.rpk + Number(d.rpk), ask: a.ask + Number(d.ask) }), { rev: 0, opex: 0, flights: 0, pax: 0, cargo: 0, rpk: 0, ask: 0 }), [s]);
  const lf = tot.ask ? tot.rpk / tot.ask : 0;
  const fuel = -(sum.data?.by_category?.fuel ?? 0);
  const paxRev = sum.data?.by_category?.passenger_revenue ?? 0;
  const fleet = g.myAircraft.length || 1;
  const nDays = Math.max(1, s.length);
  const flightHours = g.myAircraft.reduce((a, x) => a + Number(x.total_hours), 0);
  const series = (k: (d: DailyStat) => number) => s.map((d) => ({ x: d.game_day.slice(5), y: k(d) }));

  return (
    <div className="page">
      <div className="row gap wrap">
        {RANGES.map(([l, d]) => <button key={l} className={!custom.from && days === d ? 'primary small' : 'small'} onClick={() => { setDays(d); setCustom({ from: '', to: '' }); }}>{l}</button>)}
        <label className="row gap small">Custom <input type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /> to <input type="date" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></label>
        <span className="fine">Dates are game days. History is kept indefinitely.</span>
      </div>
      <div className="stats-grid">
        <Stat label="Load factor" value={pct(lf, 1)} tip="Revenue passenger-km / available seat-km: how full your seats were, weighted by distance." />
        <Stat label="RPK" value={num(tot.rpk)} tip="Revenue passenger kilometres: passengers x km flown." />
        <Stat label="ASK" value={num(tot.ask)} tip="Available seat kilometres: seats x km flown." />
        <Stat label="RASK" value={tot.ask ? `${(tot.rev / tot.ask).toFixed(2)}¢` : '-'} tip="Revenue per available seat-km (all revenue incl. cargo)." />
        <Stat label="CASK" value={tot.ask ? `${(tot.opex / tot.ask).toFixed(2)}¢` : '-'} tip="Operating cost per available seat-km." />
        <Stat label="Break-even LF" value={tot.rev && lf ? pct((tot.opex / tot.rev) * lf, 1) : '-'} tip="Load factor at which revenue would equal operating cost at your current yield." />
        <Stat label="Average fare" value={tot.pax ? money(paxRev / tot.pax) : '-'} tip="Passenger revenue / passengers (manual jobs pay on final delivery)." />
        <Stat label="Fuel cost per flight" value={tot.flights ? money(fuel / tot.flights) : '-'} />
        <Stat label="Profit per aircraft" value={money((tot.rev - tot.opex) / fleet, { compact: true })} tip="Operating profit in this period / fleet size." />
        <Stat label="Utilization" value={`${(flightHours / fleet).toFixed(0)} h`} tip="Lifetime block hours per aircraft." sub={`${(tot.flights / nDays / fleet).toFixed(1)} flights/aircraft/day`} />
        <Stat label="Passengers" value={num(tot.pax)} />
        <Stat label="Cargo" value={kg(tot.cargo)} />
      </div>
      <div className="grid2">
        <Card title="Cash balance"><LineChart series={[{ name: 'Cash (end of day)', color: '#38bdf8', points: series((d) => Number(d.cash_end_cents ?? 0) / 100) }]} format={(v) => money(v * 100, { compact: true })} /></Card>
        <Card title="Revenue & profit"><LineChart series={[
          { name: 'Revenue', color: '#22c55e', points: series((d) => d.revenue_cents / 100) },
          { name: 'Op. expenses', color: '#ef4444', points: series((d) => d.opex_cents / 100) },
          { name: 'Op. profit', color: '#eab308', points: series((d) => (d.revenue_cents - d.opex_cents) / 100) }]} format={(v) => money(v * 100, { compact: true })} /></Card>
        <Card title="Passengers & flights"><LineChart series={[{ name: 'Passengers', color: '#a78bfa', points: series((d) => d.passengers) }, { name: 'Flights', color: '#f472b6', points: series((d) => d.flights) }]} /></Card>
        <Card title="Load factor & cargo"><LineChart series={[{ name: 'Load factor %', color: '#38bdf8', points: series((d) => (Number(d.ask) ? (Number(d.rpk) / Number(d.ask)) * 100 : 0)) },
          { name: 'Cargo t', color: '#f59e0b', points: series((d) => Number(d.cargo_kg) / 1000) }]} /></Card>
      </div>
      <div className="grid2">
        <Card title="Route & city-pair profitability">
          {!routes.data?.length && <Empty>No completed flights in this period.</Empty>}
          <table className="table compact">
            <thead><tr><th>Pair</th><th className="right">Flights</th><th className="right">LF</th><th className="right">Profit</th></tr></thead>
            <tbody>{routes.data?.map((r, i) => (
              <tr key={i}><td>{airportLabel(r.origin_id)} ↔ {airportLabel(r.dest_id)} {r.route_id && <span className="fine">scheduled</span>}</td>
                <td className="right">{r.flights}</td><td className="right">{r.seats_flown ? pct(r.pax / r.seats_flown) : '-'}</td>
                <td className={`right ${r.profit_cents < 0 ? 'neg' : 'pos'}`}>{money(r.profit_cents, { compact: true })}</td></tr>
            ))}</tbody>
          </table>
          <p className="fine">Manual flights pay when jobs reach their final destination, so a connecting leg can show a loss while the next leg shows the revenue.</p>
        </Card>
        <Card title="Airport profitability">
          <table className="table compact">
            <thead><tr><th>Airport</th><th className="right">Departures</th><th className="right">Arrival revenue</th><th className="right">Departure costs</th></tr></thead>
            <tbody>{airports.data?.map((r) => (
              <tr key={r.airport_id}><td>{airportLabel(r.airport_id)}</td><td className="right">{r.departures}</td><td className="right">{money(r.revenue_cents, { compact: true })}</td><td className="right">{money(r.cost_cents, { compact: true })}</td></tr>
            ))}</tbody>
          </table>
        </Card>
      </div>
      <div className="grid2">
        <Card title="Aircraft lifetime performance (worst first)">
          <table className="table compact">
            <thead><tr><th>Aircraft</th><th className="right">Revenue</th><th className="right">Cost</th><th className="right">Profit</th></tr></thead>
            <tbody>{[...(acFin.data ?? [])].filter((r) => g.myAircraft.some((a) => a.id === r.aircraft_id))
              .sort((a, b) => (a.lifetime_revenue_cents - a.lifetime_cost_cents) - (b.lifetime_revenue_cents - b.lifetime_cost_cents)).map((r) => {
                const ac = g.myAircraft.find((a) => a.id === r.aircraft_id)!;
                const p = r.lifetime_revenue_cents - r.lifetime_cost_cents;
                return <tr key={r.aircraft_id}><td>{ac.registration} <span className="fine">{modelName(ac.model_id)}</span></td><td className="right">{money(r.lifetime_revenue_cents, { compact: true })}</td>
                  <td className="right">{money(r.lifetime_cost_cents, { compact: true })}</td><td className={`right ${p < 0 ? 'neg' : 'pos'}`}>{money(p, { compact: true })}</td></tr>;
              })}</tbody>
          </table>
        </Card>
        <Card title="Airline comparison (public metrics)">
          <table className="table compact">
            <thead><tr><th>Airline</th><th className="right">Fleet</th><th className="right">Passengers</th><th className="right">Stations</th><th className="right">Reputation</th></tr></thead>
            <tbody>{ranking.data?.map((r) => (
              <tr key={r.airline_id} className={r.airline_id === g.airlineId ? 'on' : ''}><td><span style={{ color: r.color_primary }}>■</span> {r.name}</td><td className="right">{r.fleet_size}</td>
                <td className="right">{num(r.passengers)}</td><td className="right">{r.stations}</td><td className="right">{Number(r.reputation).toFixed(0)}</td></tr>
            ))}</tbody>
          </table>
          <p className="fine">Strategic tip: sort the aircraft table above to find aircraft that lose money, then move them to thinner routes or sell them.</p>
        </Card>
      </div>
    </div>
  );
}
