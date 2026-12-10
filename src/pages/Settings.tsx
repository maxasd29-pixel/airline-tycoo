import { useState } from 'react';
import { useGame } from '../state/GameContext';
import { supabase, friendlyError } from '../lib/supabase';
import { navigate } from '../lib/router';
import { Badge, Card, ErrorText } from '../components/ui';

const STATUS: [string, 'done' | 'partial' | 'todo', string][] = [
  ['Private worlds, invitations & approvals', 'done', 'Phase 1'],
  ['GitHub sign-in, row-level security, server-side actions', 'done', 'Phase 1'],
  ['Unified airport database & interactive map', 'done', 'Phase 1'],
  ['Persistent saves, offline flight completion, idempotent ledger', 'done', 'Phase 1-2'],
  ['Starter fleet, marketplace (new/used/lease), sell & return', 'done', 'Phase 2'],
  ['Shared passenger & cargo jobs, manual dispatch, connections, consolidation bonus', 'done', 'Phase 2'],
  ['Scheduled routes with offline catch-up and shared, competitive demand', 'done', 'Phase 3 (early)'],
  ['Basic maintenance checks, grounding, loans', 'done', 'Phase 3 (early)'],
  ['Route analysis & discovery, reports, rankings, chat, achievements (core set)', 'done', 'Phase 3-5 (early)'],
  ['Cabin classes & reconfiguration, interior upgrades, ACMI (wet) short-term leases', 'done', 'Phase 3'],
  ['Hubs, maintenance bases, gates', 'todo', 'Phase 3'],
  ['Codeshares, alliances, trades between players, AI airlines', 'todo', 'Phase 4'],
  ['World events, weather, cargo contracts, livery designer', 'todo', 'Phase 5'],
];

export default function Settings() {
  const g = useGame();
  const isOwner = g.world?.owner_id === g.userId;
  const [theme, setTheme] = useState(() => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
  const [speed, setSpeed] = useState(Number(g.settings.sim_speed));
  const [limit, setLimit] = useState(g.settings.offline_limit_hours);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const applyTheme = (t: string) => {
    setTheme(t);
    if (t === 'light') document.documentElement.dataset.theme = 'light';
    else delete document.documentElement.dataset.theme;
    try { localStorage.setItem('gat:theme', t); } catch { /* preference only */ }
  };
  const saveWorld = async (extra: Record<string, unknown> = {}) => {
    setErr(null); setMsg(null);
    const { error } = await supabase.rpc('update_world_settings', { p_world: g.worldId, p_settings: { sim_speed: speed, offline_limit_hours: limit, ...extra } });
    if (error) return setErr(friendlyError(error));
    await g.syncNow();
    await g.refresh(['world']);
    setMsg('World settings saved.');
  };
  const backup = async () => {
    setErr(null);
    const { data, error } = await supabase.rpc('export_world', { p_world: g.worldId });
    if (error) return setErr(friendlyError(error));
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `world-backup-${(g.world?.name ?? 'world').replace(/[^a-z0-9]+/gi, '-')}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="page">
      <div className="grid2">
        <Card title="Display">
          <div className="row gap">
            <button className={theme === 'dark' ? 'primary small' : 'small'} onClick={() => applyTheme('dark')}>Dark operations</button>
            <button className={theme === 'light' ? 'primary small' : 'small'} onClick={() => applyTheme('light')}>Light</button>
          </div>
          <p className="fine">Display preferences are stored in this browser only. All game progress lives in the shared database. Reload the map after switching themes to change map tiles.</p>
        </Card>
        <Card title="World">
          <dl className="kv">
            <dt>World</dt><dd>{g.world?.name} <Badge>{g.world?.mode}</Badge> <Badge tone={g.world?.status === 'active' ? 'good' : 'warn'}>{g.world?.status}</Badge></dd>
            <dt>Speed</dt><dd>{g.settings.sim_speed} game minutes per real minute</dd>
            <dt>Offline operations</dt><dd>{g.settings.offline_limit_hours} real hours after each player's last visit</dd>
            <dt>Starting cash</dt><dd>${(g.settings.starting_cash_cents / 100).toLocaleString()}</dd>
            <dt>Consolidation bonus</dt><dd>{Math.round(Number(g.settings.consolidation_bonus) * 100)}%</dd>
            <dt>AI competition</dt><dd>None (AI airlines are Phase 4)</dd>
          </dl>
          {isOwner && (
            <>
              <div className="row gap wrap">
                <label>Speed<select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>{[6, 12, 24, 60].map((s) => <option key={s} value={s}>{s}x</option>)}</select></label>
                <label>Offline hours<select value={limit} onChange={(e) => setLimit(Number(e.target.value))}>{[12, 24, 48, 72, 168].map((h) => <option key={h} value={h}>{h}</option>)}</select></label>
                <button className="primary small" onClick={() => saveWorld()}>Save</button>
                {g.world?.status === 'active'
                  ? <button className="small" onClick={() => saveWorld({ status: 'paused' })}>Pause world</button>
                  : <button className="small" onClick={() => saveWorld({ status: 'active' })}>Resume world</button>}
              </div>
              <p className="fine">Changing speed re-anchors the shared clock, so game time never jumps.</p>
            </>
          )}
          {msg && <div className="ok">{msg}</div>}
          <ErrorText error={err} />
        </Card>
      </div>
      <div className="grid2">
        <Card title="Backups">
          {isOwner ? (
            <>
              <button onClick={backup}>Download world backup (JSON)</button>
              <p className="fine">Contains every record of this world (airlines, fleet, flights, ledger, routes...). Restoring is done by the project admin in the Supabase SQL editor and never overwrites an existing world - see docs/BACKUP_AND_RESTORE.md.</p>
            </>
          ) : <p className="muted small">Only the world owner can export backups.</p>}
        </Card>
        <Card title="Account">
          <button onClick={() => navigate('/')}>Back to lobby</button> <button className="danger" onClick={() => supabase.auth.signOut()}>Sign out</button>
        </Card>
      </div>
      <Card title="What is built (honest status)">
        <table className="table compact">
          <tbody>{STATUS.map(([f, s, p]) => (
            <tr key={f}><td>{f}</td><td><Badge tone={s === 'done' ? 'good' : s === 'partial' ? 'warn' : 'muted'}>{s === 'done' ? 'working' : s === 'partial' ? 'partial' : 'not built yet'}</Badge></td><td className="fine">{p}</td></tr>
          ))}</tbody>
        </table>
      </Card>
    </div>
  );
}
