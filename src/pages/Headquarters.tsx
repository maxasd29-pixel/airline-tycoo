import { useState } from 'react';
import { useGame } from '../state/GameContext';
import { supabase } from '../lib/supabase';
import { airportLabel } from '../lib/airports';
import { Badge, Card, Emblem, ErrorText, NotBuilt, useAsync } from '../components/ui';
import { AircraftSide } from '../components/AircraftArt';

const ACHIEVEMENTS: [string, string][] = [
  ['first_profitable_flight', 'First profitable flight'],
  ['first_100_passengers', 'First 100 passengers'],
  ['first_international_flight', 'First international flight'],
  ['first_jet', 'First jet aircraft'],
  ['first_million_profit', 'First $1M cumulative operating profit'],
  ['first_widebody', 'First widebody aircraft'],
  ['first_transatlantic', 'First transatlantic flight'],
  ['fleet_100', 'First 100-aircraft fleet'],
];
const BUSINESS_MODELS = ['regional', 'low_cost', 'ultra_low_cost', 'full_service', 'premium_international', 'cargo', 'hybrid'];

export default function Headquarters() {
  const g = useGame();
  const a = g.airline!;
  const [c1, setC1] = useState(a.color_primary);
  const [c2, setC2] = useState(a.color_secondary);
  const [shape, setShape] = useState(a.emblem?.shape ?? 'circle');
  const [biz, setBiz] = useState(a.business_model);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const ach = useAsync(async () => new Set((((await supabase.from('achievements').select('code').eq('airline_id', a.id)).data as any[]) ?? []).map((r) => r.code)), [a.id, g.versions.activity]);
  const names = useAsync(async () => new Map((((await supabase.from('profiles').select('id, display_name')).data as any[]) ?? []).map((p) => [p.id, p.display_name])), [a.id]);
  const crew = useAsync(async () => ((await supabase.from('airline_members').select('user_id, permissions').eq('airline_id', a.id)).data as any[]) ?? [], [a.id]);
  const save = async () => {
    setErr(null); setOk(false);
    try {
      await g.call('update_airline_identity', { p_airline: a.id, p_color_primary: c1, p_color_secondary: c2, p_emblem: { ...a.emblem, shape }, p_business_model: biz });
      setOk(true);
    } catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="page">
      <div className="grid2">
        <Card title="Company identity">
          <div className="row gap"><Emblem color={c1} secondary={c2} code={a.code} shape={shape} size={72} />
            <div><h2 style={{ margin: 0 }}>{a.name}</h2><div className="muted">Code {a.code} · HQ {airportLabel(a.hq_airport_id)} · founded {new Date(a.created_at).toLocaleDateString()}</div></div></div>
          <div className="row gap wrap">
            <label>Primary<input type="color" value={c1} onChange={(e) => setC1(e.target.value)} /></label>
            <label>Secondary<input type="color" value={c2} onChange={(e) => setC2(e.target.value)} /></label>
            <label>Emblem<select value={shape} onChange={(e) => setShape(e.target.value)}>{['circle', 'shield', 'diamond', 'square'].map((s) => <option key={s}>{s}</option>)}</select></label>
            <label>Business model<select value={biz} onChange={(e) => setBiz(e.target.value)}>{BUSINESS_MODELS.map((b) => <option key={b} value={b}>{b.replace(/_/g, ' ')}</option>)}</select></label>
          </div>
          <AircraftSide silhouette="narrowbody" primary={c1} registration={`${a.code}-LIVERY`} />
          <button className="primary" onClick={save}>Save identity</button>
          {ok && <span className="ok"> Saved.</span>}
          <ErrorText error={err} />
          <p className="fine">Per-aircraft livery colour can be changed in each aircraft's Fleet page. Full livery designer: Phase 5.</p>
        </Card>
        <Card title="Achievements">
          {ACHIEVEMENTS.map(([k, label]) => (
            <div key={k} className="row between"><span>{label}</span>{ach.data?.has(k) ? <Badge tone="good">achieved</Badge> : <Badge>locked</Badge>}</div>
          ))}
          <NotBuilt phase={5}>"First hub" and "First billion-dollar valuation" achievements.</NotBuilt>
        </Card>
      </div>
      <Card title="Airline members">
        {crew.data?.map((m) => <div key={m.user_id}>{m.user_id === g.userId ? 'You' : (names.data?.get(m.user_id) ?? m.user_id.slice(0, 8))} · {m.permissions.join(', ')}</div>)}
        {g.world?.mode === 'cooperative' ? <CoPilot onDone={crew.reload} /> : (
          <p className="fine">This is a competitive world: each player runs their own airline. Cooperative worlds let several accounts share one airline with permissions.</p>
        )}
      </Card>
    </div>
  );
}

const PERMS = ['dispatch', 'fleet', 'routes', 'finance', 'admin'];

function CoPilot({ onDone }: { onDone: () => void }) {
  const g = useGame();
  const [user, setUser] = useState('');
  const [perms, setPerms] = useState<string[]>(['dispatch', 'fleet', 'routes']);
  const [err, setErr] = useState<string | null>(null);
  const members = useAsync(async () => {
    const { data } = await supabase.from('world_members').select('user_id').eq('world_id', g.worldId).eq('status', 'approved');
    const ids = ((data as any[]) ?? []).map((m) => m.user_id).filter((id) => id !== g.userId);
    const { data: p } = await supabase.from('profiles').select('id, display_name, github_username').in('id', ids);
    return (p as any[]) ?? [];
  }, [g.worldId]);
  const add = async () => {
    setErr(null);
    try { await g.call('add_airline_member', { p_airline: g.airlineId, p_user: user, p_permissions: perms }); onDone(); } catch (e: any) { setErr(e.message); }
  };
  return (
    <div>
      <h4>Add a co-pilot</h4>
      <div className="row gap wrap">
        <select value={user} onChange={(e) => setUser(e.target.value)}>
          <option value="">Choose a world member...</option>
          {members.data?.map((m) => <option key={m.id} value={m.id}>{m.display_name} {m.github_username ? `@${m.github_username}` : ''}</option>)}
        </select>
        {PERMS.map((p) => (
          <label key={p} className="check"><input type="checkbox" checked={perms.includes(p)} onChange={(e) => setPerms(e.target.checked ? [...perms, p] : perms.filter((x) => x !== p))} /> {p}</label>
        ))}
        <button className="primary small" disabled={!user || !perms.length} onClick={add}>Add to airline</button>
      </div>
      <p className="fine">Permissions are enforced by the server on every action. A member who already runs another airline in this world cannot be added.</p>
      <ErrorText error={err} />
    </div>
  );
}
