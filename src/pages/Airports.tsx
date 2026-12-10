import { useMemo, useState } from 'react';
import { useGame } from '../state/GameContext';
import { supabase } from '../lib/supabase';
import { airport, networkAirports } from '../lib/airports';
import { countryName, money } from '../lib/format';
import { distanceKm } from '../engine/geo';
import { TIER_NAMES, tierConst } from '../engine/constants';
import { model } from '../lib/models';
import AirportPanel from '../components/AirportPanel';
import { Badge, Card, Empty, NotBuilt, useAsync } from '../components/ui';
import type { AirportRow } from '../lib/types';

export default function Airports() {
  const g = useGame();
  const [sel, setSel] = useState<number | null>(g.airline?.hq_airport_id ?? null);
  const [q, setQ] = useState('');
  const [tier, setTier] = useState(0);
  const search = useAsync(async () => {
    if (q.trim().length < 2) return [] as AirportRow[];
    const { data, error } = await supabase.rpc('search_airports', { p_query: q.trim(), p_limit: 40 });
    if (error) throw error;
    return (data as AirportRow[]) ?? [];
  }, [q]);
  const mine = [...g.myAccess].map((id) => airport(id)).filter(Boolean);
  const reach = Math.max(1500, ...g.myAircraft.map((a) => model(a.model_id)?.range_km ?? 0));
  const suggestions = useMemo(() => {
    if (!mine.length) return [];
    return networkAirports()
      .filter((a) => !g.myAccess.has(a.id) && a.cls > 0 && (!tier || a.tier === tier))
      .map((a) => ({ a, km: Math.min(...mine.map((s) => distanceKm(s!.lat, s!.lon, a.lat, a.lon))) }))
      .filter((x) => x.km <= reach && x.km > 20)
      .map((x) => ({ ...x, score: tierConst.demandWeight(x.a.tier) / (1 + x.km / 400) }))
      .sort((x, y) => y.score - x.score)
      .slice(0, 25);
  }, [g.myAccess, tier, reach]);

  return (
    <div className="page grid-side">
      <div className="stack">
        <Card title={`Your stations (${mine.length})`}>
          <table className="table compact">
            <tbody>
              {mine.sort((x, y) => y!.tier - x!.tier).map((a) => (
                <tr key={a!.id} className={`clickable ${sel === a!.id ? 'on' : ''}`} onClick={() => setSel(a!.id)}>
                  <td><strong>{a!.iata ?? a!.icao}</strong></td>
                  <td>{a!.name}<div className="fine">{a!.city}, {countryName(a!.country)}</div></td>
                  <td><Badge tone="info">T{a!.tier}</Badge>{a!.id === g.airline?.hq_airport_id && <Badge tone="good">HQ</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <NotBuilt phase={3}>Focus cities, regional & international hubs, maintenance bases and cargo hubs.</NotBuilt>
        </Card>
        <Card title="Find airports">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, city, IATA, ICAO or 2-letter country code" />
          <div className="results">
            {search.data?.map((a) => (
              <button key={a.id} className={`hq-item ${sel === a.id ? 'on' : ''}`} onClick={() => setSel(a.id)}>
                <strong>{a.iata ?? a.ident}</strong> {a.name} <span className="muted small">{a.served_city ?? a.municipality}, {countryName(a.iso_country)} · T{a.tier}{g.myAccess.has(a.id) ? ' · yours' : ''}</span>
              </button>
            ))}
            {q.length >= 2 && !search.loading && !search.data?.length && <Empty>No matches.</Empty>}
          </div>
        </Card>
        <Card title="Expansion opportunities" actions={
          <select value={tier} onChange={(e) => setTier(Number(e.target.value))}>
            <option value={0}>Any tier</option>{[1, 2, 3, 4, 5, 6].map((t) => <option key={t} value={t}>Tier {t}</option>)}
          </select>}>
          <p className="fine">Scheduled-service airports within your network reach ({Math.round(reach).toLocaleString()} km), ranked by simulated demand and proximity.</p>
          <table className="table compact">
            <tbody>
              {suggestions.map(({ a, km }) => (
                <tr key={a.id} className="clickable" onClick={() => setSel(a.id)}>
                  <td><strong>{a.iata ?? a.icao}</strong> {a.city}</td>
                  <td><Badge>T{a.tier} {TIER_NAMES[a.tier]}</Badge></td>
                  <td className="right">{Math.round(km)} km</td>
                  <td className="right">{money(tierConst.accessFeeCents(a.tier) * g.settings.airport_access_multiplier, { compact: true })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
      <div>{sel != null && <AirportPanel airportId={sel} />}</div>
    </div>
  );
}
