import { useEffect, useRef, useState } from 'react';
import { useGame, useServerNow } from '../state/GameContext';
import { supabase } from '../lib/supabase';
import { money, num, relTime } from '../lib/format';
import { Badge, Card, Emblem, ErrorText, NotBuilt, useAsync } from '../components/ui';
import type { Activity } from '../lib/types';

export default function Multiplayer() {
  const g = useGame();
  const now = useServerNow(10000);
  const isOwner = g.world?.owner_id === g.userId;
  const rankings = useAsync(async () => ((await supabase.rpc('world_rankings', { p_world: g.worldId })).data as any[]) ?? [], [g.worldId, g.versions.activity, g.versions.ledger]);
  const feed = useAsync(async () => ((await supabase.from('world_activity').select('*').eq('world_id', g.worldId).order('id', { ascending: false }).limit(60)).data as Activity[]) ?? [], [g.worldId, g.versions.activity]);
  const members = useAsync(async () => {
    const { data } = await supabase.from('world_members').select('user_id, role, status').eq('world_id', g.worldId);
    const ids = ((data as any[]) ?? []).map((m) => m.user_id);
    const { data: profiles } = await supabase.from('profiles').select('*').in('id', ids);
    return ((data as any[]) ?? []).map((m) => ({ ...m, profile: (profiles as any[])?.find((p) => p.id === m.user_id) }));
  }, [g.worldId, g.versions.activity]);
  const pending = useAsync(async () => (isOwner ? ((await supabase.rpc('pending_requests', { p_world: g.worldId })).data as any[]) ?? [] : []), [g.worldId, isOwner, g.versions.activity]);
  const [err, setErr] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);

  const decide = async (user: string, decision: string) => {
    setErr(null);
    const { error } = await supabase.rpc('decide_membership', { p_world: g.worldId, p_user: user, p_decision: decision });
    if (error) setErr(error.message);
    pending.reload();
    members.reload();
  };
  const sorts: [string, string][] = [['valuation_cents', 'Valuation'], ['passengers', 'Passengers'], ['reputation', 'Reputation'], ['fleet_size', 'Fleet']];
  const [by, setBy] = useState('valuation_cents');
  const ranked = [...(rankings.data ?? [])].sort((a, b) => Number(b[by]) - Number(a[by]));

  return (
    <div className="page">
      <div className="grid2">
        <Card title="Rankings" actions={<select value={by} onChange={(e) => setBy(e.target.value)}>{sorts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}>
          <table className="table">
            <thead><tr><th>#</th><th>Airline</th><th className="right">Valuation</th><th className="right">Fleet</th><th className="right">Passengers</th><th className="right">Routes</th><th className="right">Rep.</th></tr></thead>
            <tbody>{ranked.map((r, i) => (
              <tr key={r.airline_id} className={r.airline_id === g.airlineId ? 'on' : ''}>
                <td>{i + 1}</td>
                <td className="row gap"><Emblem color={r.color_primary} code={r.code} size={22} /> <div><strong>{r.name}</strong><div className="fine">{r.owner_name} · level {r.level}</div></div></td>
                <td className="right">{money(r.valuation_cents, { compact: true })}</td><td className="right">{r.fleet_size}</td>
                <td className="right">{num(r.passengers)}</td><td className="right">{r.routes}</td><td className="right">{Number(r.reputation).toFixed(0)}</td>
              </tr>
            ))}</tbody>
          </table>
          <p className="fine">Public: fleets, routes, flights, stations, rankings. Private: cash, ledger, per-flight economics (only valuation is shared, as a ranking).</p>
        </Card>
        <Card title="World activity">
          <ul className="feed">
            {feed.data?.map((a) => {
              const al = g.airlineById(a.airline_id);
              return <li key={a.id}><Badge tone={a.kind === 'milestone' ? 'good' : a.kind === 'founding' ? 'info' : 'muted'}>{a.kind}</Badge> {al && <span style={{ color: al.color_primary }}>■ </span>}{a.message}<div className="fine">{relTime(a.created_at, now)}</div></li>;
            })}
          </ul>
        </Card>
      </div>
      <div className="grid2">
        <Chat />
        <Card title="Members & invitations">
          {isOwner && (
            <div className="invite">
              <div>Invite code: <code className="code big">{code ?? g.world?.invite_code}</code> <button className="small" onClick={() => navigator.clipboard?.writeText(code ?? g.world?.invite_code ?? '')}>Copy</button></div>
              <button className="small" onClick={async () => setCode((await supabase.rpc('regenerate_invite_code', { p_world: g.worldId })).data as string)}>Generate new code</button>
              <p className="fine">Share the code with your friend. They sign in with GitHub, enter it in the lobby, and you approve them here. Random users cannot join without your approval.</p>
            </div>
          )}
          {pending.data?.map((p) => (
            <div key={p.user_id} className="row between">
              <span>{p.display_name} <span className="muted">@{p.github_username}</span> <Badge tone="warn">pending</Badge></span>
              <span className="row gap"><button className="small primary" onClick={() => decide(p.user_id, 'approved')}>Approve</button><button className="small" onClick={() => decide(p.user_id, 'rejected')}>Reject</button></span>
            </div>
          ))}
          <table className="table compact">
            <tbody>{members.data?.filter((m) => m.status === 'approved').map((m) => (
              <tr key={m.user_id}><td>{m.profile?.display_name ?? 'Pilot'} <span className="muted">{m.profile?.github_username ? `@${m.profile.github_username}` : ''}</span></td><td><Badge>{m.role}</Badge></td>
                <td>{isOwner && m.role !== 'owner' && <button className="small danger" onClick={() => confirm('Remove this member from the world? Their airline stays in the database but they lose access.') && decide(m.user_id, 'removed')}>Remove</button>}</td></tr>
            ))}</tbody>
          </table>
          <ErrorText error={err} />
          {g.world?.mode === 'cooperative' && <p className="fine">Cooperative world: add a member to your airline (with permissions) from Headquarters.</p>}
        </Card>
      </div>
      <NotBuilt phase={4}>Codeshare and connecting-passenger agreements, aircraft sales/leases between players, alliances, joint cargo contracts and AI airlines.</NotBuilt>
    </div>
  );
}

function Chat() {
  const g = useGame();
  const now = useServerNow(15000);
  const [body, setBody] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const msgs = useAsync(async () => {
    const { data } = await supabase.from('chat_messages').select('*').eq('world_id', g.worldId).order('id', { ascending: false }).limit(50);
    return ((data as any[]) ?? []).reverse();
  }, [g.worldId, g.versions.chat]);
  const names = useAsync(async () => {
    const { data } = await supabase.from('profiles').select('id, display_name');
    return new Map(((data as any[]) ?? []).map((p) => [p.id, p.display_name]));
  }, [g.worldId]);
  useEffect(() => { box.current?.scrollTo({ top: 1e9 }); }, [msgs.data]);
  const send = async () => {
    if (!body.trim()) return;
    await supabase.rpc('send_chat', { p_world: g.worldId, p_body: body });
    setBody('');
    msgs.reload();
  };
  return (
    <Card title="Friendly chat">
      <div className="chat" ref={box}>
        {msgs.data?.map((m) => (
          <div key={m.id} className={m.user_id === g.userId ? 'me' : ''}><strong>{names.data?.get(m.user_id) ?? 'Pilot'}</strong> {m.body} <span className="fine">{relTime(m.created_at, now)}</span></div>
        ))}
      </div>
      <div className="row gap"><input value={body} maxLength={500} onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} placeholder="Say something nice..." /><button onClick={send}>Send</button></div>
    </Card>
  );
}
