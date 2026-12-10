import { useMemo, useState } from 'react';
import { useGame } from '../state/GameContext';
import { networkAirports, type AirportLite } from '../lib/airports';
import { friendlyError } from '../lib/supabase';
import { countryName, money } from '../lib/format';
import { model } from '../lib/models';
import { TIER_NAMES } from '../engine/constants';
import { AircraftSide } from '../components/AircraftArt';
import { Card, Emblem, ErrorText } from '../components/ui';
import { supabase } from '../lib/supabase';

const REGIONS: [string, string, string][] = [
  ['north_america', 'North America', 'NA'],
  ['europe', 'Europe', 'EU'],
  ['asia', 'Asia', 'AS'],
  ['south_america', 'South America', 'SA'],
  ['africa', 'Africa', 'AF'],
  ['oceania', 'Oceania', 'OC'],
];

const STARTERS: [string, string, string, string][] = [
  ['grand_caravan', '2 x Cessna 208B Grand Caravan EX', 'c208b', 'Balanced 12-seat workhorses; rugged and cheap to run.'],
  ['king_air', '2 x Beechcraft King Air 200', 'be200', 'Faster with longer range, but only 8 seats each.'],
  ['twin_otter', '1 x DHC-6 Twin Otter + 1 x Cessna 172', 'dhc6', '19-seat STOL utility aircraft plus a light 3-seat trainer.'],
];

const BUSINESS_MODELS = ['regional', 'low_cost', 'ultra_low_cost', 'full_service', 'premium_international', 'cargo', 'hybrid'];

export default function CreateAirline() {
  const g = useGame();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [c1, setC1] = useState('#38bdf8');
  const [c2, setC2] = useState('#0f172a');
  const [shape, setShape] = useState('circle');
  const [region, setRegion] = useState('north_america');
  const [hq, setHq] = useState<AirportLite | null>(null);
  const [q, setQ] = useState('');
  const [starter, setStarter] = useState('grand_caravan');
  const [biz, setBiz] = useState('regional');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const continent = REGIONS.find((r) => r[0] === region)![2];
  const candidates = useMemo(() => {
    const all = networkAirports().filter((a) => a.tier >= 1 && a.tier <= 4 && a.cls >= 1);
    const s = q.trim().toLowerCase();
    if (s) {
      return all
        .filter((a) => a.iata?.toLowerCase() === s || a.icao?.toLowerCase() === s || a.name.toLowerCase().includes(s) || a.city.toLowerCase().includes(s))
        .slice(0, 30);
    }
    return all.filter((a) => a.continent === continent && a.tier >= 3).sort((a, b) => b.tier - a.tier || a.city.localeCompare(b.city)).slice(0, 40);
  }, [q, continent]);

  const submit = async () => {
    if (!hq) return setErr('Choose a headquarters airport');
    setBusy(true);
    setErr(null);
    const { error } = await supabase.rpc('create_airline', {
      p_world: g.worldId,
      p_name: name.trim(),
      p_code: code.trim().toUpperCase(),
      p_color_primary: c1,
      p_color_secondary: c2,
      p_emblem: { shape, glyph: 'code' },
      p_hq_airport: hq.id,
      p_region: region,
      p_starter: starter,
      p_business_model: biz,
    });
    setBusy(false);
    if (error) return setErr(friendlyError(error));
    await g.syncNow();
    await g.refresh();
  };

  const starterModel = model(STARTERS.find((s) => s[0] === starter)![2])!;
  return (
    <div className="create-airline">
      <h1>Found your airline</h1>
      <p className="muted">
        You start with {money(g.settings.starting_cash_cents)} in simulated currency, a small owned fleet, your headquarters and up to four nearby
        stations. Everything is saved on the server.
      </p>
      <div className="grid2 wide-gap">
        <Card title="Identity">
          <label>Airline name<input value={name} maxLength={50} onChange={(e) => setName(e.target.value)} placeholder="Carolina Skyways" /></label>
          <label>Airline code (2-3 letters/digits, unique in this world)
            <input value={code} maxLength={3} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} placeholder="CSK" />
          </label>
          <div className="row gap wrap">
            <label>Primary<input type="color" value={c1} onChange={(e) => setC1(e.target.value)} /></label>
            <label>Secondary<input type="color" value={c2} onChange={(e) => setC2(e.target.value)} /></label>
            <label>Emblem
              <select value={shape} onChange={(e) => setShape(e.target.value)}>
                {['circle', 'shield', 'diamond', 'square'].map((s) => <option key={s}>{s}</option>)}
              </select>
            </label>
            <Emblem color={c1} secondary={c2} code={code || 'XX'} shape={shape} size={56} />
          </div>
          <label>Business model
            <select value={biz} onChange={(e) => setBiz(e.target.value)}>
              {BUSINESS_MODELS.map((b) => <option key={b} value={b}>{b.replace(/_/g, ' ')}</option>)}
            </select>
          </label>
          <p className="fine">Business model is your stated strategy; it does not lock any feature.</p>
        </Card>
        <Card title="Starter fleet">
          {STARTERS.map(([k, label, , desc]) => (
            <label key={k} className={`choice ${starter === k ? 'on' : ''}`}>
              <input type="radio" checked={starter === k} onChange={() => setStarter(k)} />
              <div><strong>{label}</strong><div className="muted small">{desc}</div></div>
            </label>
          ))}
          <AircraftSide silhouette={starterModel.silhouette} primary={c1} registration={code ? `${code}-001` : ''} />
          <div className="muted small">
            {starterModel.manufacturer} {starterModel.model}: {starterModel.seats} seats ({starterModel.reference_config}), {starterModel.range_km.toLocaleString()} km range,{' '}
            {starterModel.cruise_kmh} km/h
          </div>
        </Card>
      </div>
      <Card title="Headquarters">
        <div className="row gap wrap">
          {REGIONS.map(([k, label]) => (
            <button key={k} className={region === k ? 'primary small' : 'small'} onClick={() => { setRegion(k); setQ(''); }}>{label}</button>
          ))}
          <input className="grow" value={q} onChange={(e) => setQ(e.target.value)} placeholder="...or search any scheduled airport (tier 1-4): name, city, IATA, ICAO" />
        </div>
        <p className="fine">Global megahubs and international hubs (tiers 5-6) cannot be a starting base; earn access to them later.</p>
        <div className="hq-list">
          {candidates.map((a) => (
            <button key={a.id} className={`hq-item ${hq?.id === a.id ? 'on' : ''}`} onClick={() => setHq(a)}>
              <strong>{a.iata ?? a.icao}</strong> {a.name}
              <span className="muted small"> {a.city}, {countryName(a.country)} - Tier {a.tier} {TIER_NAMES[a.tier]}</span>
            </button>
          ))}
          {!candidates.length && <p className="muted">No matching airports.</p>}
        </div>
      </Card>
      <ErrorText error={err} />
      <button className="primary big" disabled={busy || !name.trim() || code.length < 2 || !hq} onClick={submit}>
        {busy ? 'Founding...' : `Found ${name || 'airline'}${hq ? ` at ${hq.iata ?? hq.icao}` : ''}`}
      </button>
    </div>
  );
}
