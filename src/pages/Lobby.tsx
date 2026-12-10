import { useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase, friendlyError } from '../lib/supabase';
import { navigate } from '../lib/router';
import type { WorldSummary } from '../lib/types';
import { Badge, Card, ErrorText, useAsync } from '../components/ui';

function PendingList({ worldId, onChange }: { worldId: string; onChange: () => void }) {
  const q = useAsync(async () => {
    const { data, error } = await supabase.rpc('pending_requests', { p_world: worldId });
    if (error) throw error;
    return data as { user_id: string; display_name: string; github_username: string | null; requested_at: string }[];
  }, [worldId]);
  const decide = async (user: string, decision: string) => {
    await supabase.rpc('decide_membership', { p_world: worldId, p_user: user, p_decision: decision });
    q.reload();
    onChange();
  };
  if (!q.data?.length) return null;
  return (
    <div className="pending">
      <strong>Join requests</strong>
      {q.data.map((p) => (
        <div key={p.user_id} className="row between">
          <span>
            {p.display_name} {p.github_username && <span className="muted">@{p.github_username}</span>}
          </span>
          <span className="row gap">
            <button className="primary small" onClick={() => decide(p.user_id, 'approved')}>Approve</button>
            <button className="small" onClick={() => decide(p.user_id, 'rejected')}>Reject</button>
          </span>
        </div>
      ))}
    </div>
  );
}

export default function Lobby({ session }: { session: Session }) {
  const worlds = useAsync(async () => {
    const { data, error } = await supabase.rpc('my_worlds');
    if (error) throw error;
    return data as WorldSummary[];
  }, []);
  const [name, setName] = useState('');
  const [speed, setSpeed] = useState(12);
  const [offline, setOffline] = useState(48);
  const [mode, setMode] = useState<'competitive' | 'cooperative'>('competitive');
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const user = session.user;

  const create = async () => {
    setBusy(true);
    setErr(null);
    const { data, error } = await supabase.rpc('create_world', {
      p_name: name || 'Our World',
      p_settings: { sim_speed: speed, offline_limit_hours: offline, mode },
    });
    setBusy(false);
    if (error) return setErr(friendlyError(error));
    navigate(`/world/${data}`);
  };
  const join = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    const { data, error } = await supabase.rpc('request_join_world', { p_code: code });
    setBusy(false);
    if (error) return setErr(friendlyError(error));
    setMsg(data.status === 'approved' ? `You are already a member of ${data.world_name}.` : `Request sent to "${data.world_name}". The world owner must approve you.`);
    worlds.reload();
  };

  return (
    <div className="lobby">
      <header className="lobby-h">
        <div className="brand">
          <svg viewBox="0 0 64 64" width="28" height="28"><path d="M32 6l5 19 20 8-20 6-5 19-5-19-20-6 20-8z" fill="var(--accent)" /></svg>
          <strong>Global Airline Tycoon</strong>
        </div>
        <div className="row gap">
          <span className="muted">{user.user_metadata?.user_name ? `@${user.user_metadata.user_name}` : user.email}</span>
          <button className="small" onClick={() => supabase.auth.signOut()}>Sign out</button>
        </div>
      </header>
      <main className="lobby-grid">
        <Card title="Your worlds">
          <ErrorText error={worlds.error} />
          {worlds.loading && <div className="spinner" />}
          {!worlds.loading && !worlds.data?.length && <p className="muted">No worlds yet. Create one and share the invite code with your friend, or join theirs.</p>}
          {worlds.data?.map((w) => (
            <div key={w.world_id} className="world-row">
              <div>
                <div className="row gap">
                  <strong>{w.name}</strong>
                  <Badge tone={w.status === 'approved' ? 'good' : 'warn'}>{w.status === 'approved' ? w.role : 'awaiting approval'}</Badge>
                  <Badge>{w.mode}</Badge>
                </div>
                <div className="muted small">
                  Owner {w.owner_name ?? '-'} - {w.member_count} member(s)
                  {w.invite_code && <> - invite code <code className="code">{w.invite_code}</code></>}
                </div>
                {w.role === 'owner' && <PendingList worldId={w.world_id} onChange={worlds.reload} />}
              </div>
              {w.status === 'approved' && (
                <button className="primary" onClick={() => navigate(`/world/${w.world_id}`)}>
                  {w.has_airline ? 'Resume' : 'Found airline'}
                </button>
              )}
            </div>
          ))}
        </Card>
        <div className="stack">
          <Card title="Create a private world">
            <label>World name<input value={name} onChange={(e) => setName(e.target.value)} placeholder="Friends Sky" maxLength={60} /></label>
            <div className="grid2">
              <label>
                World speed
                <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
                  {[6, 12, 24, 60].map((s) => <option key={s} value={s}>{s} game min / real min{s === 12 ? ' (default)' : ''}</option>)}
                </select>
              </label>
              <label>
                Offline operations
                <select value={offline} onChange={(e) => setOffline(Number(e.target.value))}>
                  {[12, 24, 48, 72, 168].map((h) => <option key={h} value={h}>{h} real hours{h === 48 ? ' (default)' : ''}</option>)}
                </select>
              </label>
            </div>
            <label>
              Mode
              <select value={mode} onChange={(e) => setMode(e.target.value as any)}>
                <option value="competitive">Competitive - each player owns an airline (default)</option>
                <option value="cooperative">Cooperative - players may share one airline</option>
              </select>
            </label>
            <p className="fine">
              Automated routes and costs continue for the offline period after a player's last visit, then that airline pauses until
              they return. AI competitors are not available yet (Phase 4).
            </p>
            <button className="primary" disabled={busy} onClick={create}>Create world</button>
          </Card>
          <Card title="Join with an invite code">
            <div className="row gap">
              <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="8-character code" maxLength={8} />
              <button disabled={busy || code.length < 8} onClick={join}>Request to join</button>
            </div>
            {msg && <div className="ok">{msg}</div>}
          </Card>
          <ErrorText error={err} />
        </div>
      </main>
    </div>
  );
}
