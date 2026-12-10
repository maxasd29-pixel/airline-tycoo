import { useState } from 'react';
import { useGame } from '../state/GameContext';
import { supabase } from '../lib/supabase';
import { countryName, money, num, uuid } from '../lib/format';
import { navigate } from '../lib/router';
import { RUNWAY_CLASS_NAMES, TIER_NAMES, tierConst } from '../engine/constants';
import { model } from '../lib/models';
import { Badge, Card, Emblem, ErrorText, NotBuilt, useAsync } from './ui';
import type { AirportRow } from '../lib/types';

export default function AirportPanel({ airportId, onClose }: { airportId: number; onClose?: () => void }) {
  const g = useGame();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ap = useAsync(async () => {
    const { data, error } = await supabase.from('airports').select('*').eq('id', airportId).single();
    if (error) throw error;
    return data as AirportRow;
  }, [airportId]);
  const quote = useAsync(async () => {
    const { data, error } = await supabase.rpc('airport_access_quote', { p_airline: g.airlineId, p_airport: airportId });
    if (error) throw error;
    return data as any;
  }, [airportId, g.airlineId, g.access.length]);
  const jobs = useAsync(async () => {
    const { count } = await supabase.from('jobs').select('id', { count: 'exact', head: true })
      .eq('world_id', g.worldId).eq('current_airport_id', airportId).eq('status', 'available');
    return count ?? 0;
  }, [airportId, g.versions.jobs]);

  const a = ap.data;
  const holders = g.access.filter((x) => Number(x.airport_id) === airportId).map((x) => g.airlineById(x.airline_id)).filter(Boolean);
  const mine = g.myAccess.has(airportId);
  const unlock = async () => {
    setBusy(true);
    setErr(null);
    try {
      await g.call('unlock_airport', { p_airline: g.airlineId, p_airport: airportId, p_request: uuid() });
      quote.reload();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const a320 = model('a20n')!;
  return (
    <Card
      className="airport-panel"
      title={a ? <>{a.iata ?? a.icao ?? a.ident} <span className="muted">{a.name}</span></> : 'Airport'}
      actions={onClose && <button className="ghost" onClick={onClose}>x</button>}
    >
      <ErrorText error={ap.error} />
      {a && (
        <>
          <div className="row gap wrap">
            <Badge tone="info">Tier {a.tier} · {TIER_NAMES[a.tier]}</Badge>
            {a.scheduled_service ? <Badge tone="good">Scheduled service</Badge> : <Badge>No scheduled service</Badge>}
            {mine && <Badge tone="good">In your network</Badge>}
          </div>
          <dl className="kv">
            <dt>Codes</dt><dd>IATA {a.iata ?? '-'} · ICAO {a.icao ?? '-'} · ident {a.ident}</dd>
            <dt>Served city</dt><dd>{a.served_city || a.municipality || '-'}</dd>
            <dt>Country / region</dt><dd>{countryName(a.iso_country)} {a.region_name ? `· ${a.region_name}` : a.iso_region ? `· ${a.iso_region}` : ''}</dd>
            <dt>Location</dt><dd>{a.lat.toFixed(4)}, {a.lon.toFixed(4)}</dd>
            <dt>Elevation</dt><dd>{a.elevation_ft != null ? `${num(a.elevation_ft)} ft` : 'unknown'}</dd>
            <dt>Facility</dt><dd>{a.facility_type.replace(/_/g, ' ')} <span className="fine">(source {a.data_sources})</span></dd>
            <dt>Aircraft compatibility</dt><dd>Class {a.max_runway_class}: {RUNWAY_CLASS_NAMES[a.max_runway_class]} <span className="fine">({a.runway_basis})</span></dd>
          </dl>
          <div className="sim-box">
            <div className="fine">Simulated gameplay values (not real statistics)</div>
            <dl className="kv">
              <dt>Tier basis</dt><dd>{a.tier_basis}</dd>
              <dt>Passenger demand index</dt><dd>{tierConst.demandWeight(a.tier)} (relative)</dd>
              <dt>Open jobs here now</dt><dd>{jobs.data ?? '-'}</dd>
              <dt>Station opening fee</dt><dd>{quote.data ? money(quote.data.fee_cents) : '-'}</dd>
              <dt>Landing fee (A320neo)</dt><dd>{money(Math.max(tierConst.landingMinCents(a.tier), Math.round((tierConst.landingPerTonneCents(a.tier) * a320.mtow_kg) / 1000)))}</dd>
              <dt>Handling per passenger</dt><dd>{money(tierConst.handlingPaxCents(a.tier))}</dd>
            </dl>
          </div>
          <div>
            <strong className="small">Airlines with access</strong>
            <div className="row gap wrap">
              {holders.length ? holders.map((h) => (
                <span key={h!.id} className="row gap small"><Emblem color={h!.color_primary} secondary={h!.color_secondary} code={h!.code} size={20} /> {h!.name}</span>
              )) : <span className="muted small">none yet</span>}
            </div>
          </div>
          <NotBuilt phase={3}>Gate availability, hubs, maintenance bases and other player facilities.</NotBuilt>
          <div className="row gap wrap" style={{ marginTop: 8 }}>
            {mine ? (
              <button className="primary" onClick={() => navigate(`/world/${g.worldId}/dispatch?airport=${airportId}`)}>Dispatch from here</button>
            ) : quote.data && (
              <>
                <button className="primary" disabled={busy || !quote.data.eligible} onClick={unlock}>Open station · {money(quote.data.fee_cents)}</button>
                {!quote.data.eligible && (
                  <span className="muted small">
                    {!quote.data.compatible ? 'Not operable with current aircraft types. ' : ''}
                    {quote.data.level < quote.data.required_level ? `Needs company level ${quote.data.required_level}. ` : ''}
                    {Number(quote.data.reputation) < quote.data.required_reputation ? `Needs reputation ${quote.data.required_reputation}. ` : ''}
                    {quote.data.nearest_station_km > quote.data.network_reach_km ? `Too far from your network (${num(quote.data.nearest_station_km)} km > ${num(quote.data.network_reach_km)} km reach). ` : ''}
                  </span>
                )}
              </>
            )}
            <button onClick={() => navigate(`/world/${g.worldId}/routes?a=${airportId}`)}>Analyze routes</button>
          </div>
          <ErrorText error={err} />
        </>
      )}
    </Card>
  );
}
