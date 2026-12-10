import { lazy, Suspense, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { GameProvider, useGame, useServerNow } from '../state/GameContext';
import { navigate } from '../lib/router';
import { gameDate, money, relTime } from '../lib/format';
import { gameTimeAt } from '../engine/clock';
import { levelForXp, xpForNextLevel } from '../engine/constants';
import { Emblem } from '../components/ui';
import CreateAirline from './CreateAirline';

const pages: Record<string, ReturnType<typeof lazy>> = {
  dashboard: lazy(() => import('./Dashboard')),
  map: lazy(() => import('./WorldMap')),
  dispatch: lazy(() => import('./Dispatch')),
  fleet: lazy(() => import('./Fleet')),
  market: lazy(() => import('./Market')),
  airports: lazy(() => import('./Airports')),
  routes: lazy(() => import('./Routes')),
  finance: lazy(() => import('./Finance')),
  analytics: lazy(() => import('./Analytics')),
  multiplayer: lazy(() => import('./Multiplayer')),
  hq: lazy(() => import('./Headquarters')),
  settings: lazy(() => import('./Settings')),
};

const NAV: [string, string, string][] = [
  ['dashboard', 'Dashboard', 'M3 13h8V3H3zm10 8h8V11h-8zM3 21h8v-6H3zm10-18v6h8V3z'],
  ['map', 'World Map', 'M15 5l-6-2-6 2v16l6-2 6 2 6-2V3z'],
  ['dispatch', 'Dispatch', 'M2.5 19h19v2h-19zm19.6-9.4c-.2-.8-1-1.3-1.8-1L14.7 10 7.4 3.2l-2 .5 4.4 7.6-5.3 1.4-2.1-1.6-1.4.4 2.8 4.8 18.7-5c.8-.3 1.3-1.1 1-1.9z'],
  ['fleet', 'Fleet', 'M21 16v-2l-8-5V3.5a1.5 1.5 0 00-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5z'],
  ['market', 'Marketplace', 'M7 18a2 2 0 100 4 2 2 0 000-4zM1 2v2h2l3.6 7.6L5.2 14A2 2 0 007 17h12v-2H7.4l1.1-2h7.5a2 2 0 001.7-1l3.6-6.5A1 1 0 0020.4 4H5.2L4.3 2zm16 16a2 2 0 100 4 2 2 0 000-4z'],
  ['airports', 'Airports', 'M12 2a7 7 0 00-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 00-7-7zm0 9.5A2.5 2.5 0 1112 6.5a2.5 2.5 0 010 5z'],
  ['routes', 'Routes', 'M4 7a3 3 0 106 0 3 3 0 00-6 0zm10 10a3 3 0 106 0 3 3 0 00-6 0zM7 10v4a3 3 0 003 3h4M17 14v-4a3 3 0 00-3-3h-4'],
  ['finance', 'Finance', 'M11.8 10.9c-2.3-.6-3-1.2-3-2.1 0-1.1 1-1.9 2.7-1.9 1.8 0 2.4.8 2.5 2.1h2.2c-.1-1.7-1.1-3.3-3.2-3.8V3h-3v2.2C8 5.6 6.5 6.8 6.5 8.8c0 2.3 1.9 3.4 4.7 4.1 2.5.6 3 1.5 3 2.4 0 .7-.5 1.8-2.7 1.8-2.1 0-2.9-.9-3-2.1H6.3c.1 2.2 1.8 3.5 3.7 3.9V21h3v-2.2c1.9-.4 3.5-1.5 3.5-3.6 0-2.8-2.4-3.7-4.7-4.3z'],
  ['analytics', 'Analytics', 'M5 9.2h3V19H5zM10.6 5h2.8v14h-2.8zm5.6 8H19v6h-2.8z'],
  ['multiplayer', 'Multiplayer', 'M16 11a3 3 0 100-6 3 3 0 000 6zm-8 0a3 3 0 100-6 3 3 0 000 6zm0 2c-2.3 0-7 1.2-7 3.5V19h14v-2.5C15 14.2 10.3 13 8 13zm8 0c-.3 0-.6 0-1 .1 1.2.8 2 2 2 3.4V19h6v-2.5c0-2.3-4.7-3.5-7-3.5z'],
  ['hq', 'Headquarters', 'M12 3L2 12h3v8h6v-6h2v6h6v-8h3z'],
  ['settings', 'Settings', 'M19.1 12.9a7 7 0 000-1.8l2-1.6-2-3.4-2.4 1a7 7 0 00-1.6-.9L14.8 3h-4l-.4 2.6a7 7 0 00-1.6.9l-2.4-1-2 3.4 2 1.6a7 7 0 000 1.8l-2 1.6 2 3.4 2.4-1c.5.4 1 .7 1.6.9l.4 2.6h4l.4-2.6c.6-.2 1.1-.5 1.6-.9l2.4 1 2-3.4zM12.8 15.5a3.5 3.5 0 110-7 3.5 3.5 0 010 7z'],
];

function SaveStatus() {
  const g = useGame();
  const now = useServerNow(5000);
  if (g.connection === 'offline') return <span className="save bad">Offline - actions paused</span>;
  if (g.connection === 'reconnecting') return <span className="save warn">Reconnecting...</span>;
  if (g.saving) return <span className="save">Saving...</span>;
  return (
    <span className="save good" title="All progress is stored in the shared database. Last synchronization with the server.">
      Saved - synced {g.lastSyncMs ? relTime(g.lastSyncMs, now) : '-'}
    </span>
  );
}

function TopBar() {
  const g = useGame();
  const now = useServerNow(1000);
  const a = g.airline;
  const level = a ? levelForXp(a.xp) : 1;
  const next = xpForNextLevel(level);
  return (
    <header className="topbar">
      <button className="ghost hamburger" onClick={() => document.body.classList.toggle('nav-open')} aria-label="Menu">≡</button>
      {a && (
        <div className="row gap airline-chip" onClick={() => navigate(`/world/${g.worldId}/hq`)}>
          <Emblem color={a.color_primary} secondary={a.color_secondary} code={a.code} shape={a.emblem?.shape} size={30} />
          <div>
            <div className="strong">{a.name}</div>
            <div className="muted small">{g.world?.name}</div>
          </div>
        </div>
      )}
      <div className="top-stats">
        <div title="Cash balance"><span className="muted small">Cash</span><strong className={Number(g.finances?.cash_cents) < 0 ? 'neg' : ''}>{money(g.finances?.cash_cents, { compact: true })}</strong></div>
        <div title={next ? `${a?.xp ?? 0} / ${next} XP to next level` : 'Max level'}><span className="muted small">Level</span><strong>{level}</strong></div>
        <div title="Airline reputation 0-100"><span className="muted small">Reputation</span><strong>{Number(a?.reputation ?? 0).toFixed(0)}</strong></div>
        <div title={`Shared world clock - ${g.settings.sim_speed} game minutes per real minute`}>
          <span className="muted small">World time</span>
          <strong>{g.anchor ? gameDate(gameTimeAt(g.anchor, now)) : '-'}</strong>
        </div>
      </div>
      <SaveStatus />
    </header>
  );
}

function Shell({ page, sub }: { page: string; sub?: string }) {
  const g = useGame();
  useEffect(() => document.body.classList.remove('nav-open'), [page]);
  if (g.loadError && !g.ready) {
    return (
      <div className="center-page">
        <div className="card narrow">
          <h2>Cannot open this world</h2>
          <p>{g.loadError}</p>
          <button onClick={() => navigate('/')}>Back to lobby</button>
        </div>
      </div>
    );
  }
  if (!g.ready) return <div className="center-page"><div className="spinner" /><p className="muted">Synchronizing with the world...</p></div>;
  if (!g.airlineId) return <CreateAirline />;
  const Page = pages[page] ?? pages.dashboard;
  const unread = g.notifications.filter((n) => !n.read_at).length;
  return (
    <div className={`shell ${page === 'map' ? 'full' : ''}`}>
      <nav className="sidenav">
        <div className="brand" onClick={() => navigate('/')} title="Back to lobby">
          <svg viewBox="0 0 64 64" width="24" height="24"><path d="M32 6l5 19 20 8-20 6-5 19-5-19-20-6 20-8z" fill="var(--accent)" /></svg>
          <span>Airline Tycoon</span>
        </div>
        {NAV.map(([k, label, icon]) => (
          <a key={k} className={page === k ? 'active' : ''} href={`#/world/${g.worldId}/${k}`}>
            <svg viewBox="0 0 24 24" width="18" height="18"><path d={icon} fill="currentColor" /></svg>
            <span>{label}</span>
            {k === 'dashboard' && unread > 0 && <span className="pill">{unread}</span>}
          </a>
        ))}
      </nav>
      <div className="main">
        <TopBar />
        {g.connection !== 'online' && (
          <div className="banner warn">
            {g.connection === 'offline'
              ? 'You are offline. Nothing is lost: your aircraft keep flying on the server. Actions are disabled until you reconnect.'
              : 'Connection to live updates lost - retrying. Data will be revalidated automatically.'}
          </div>
        )}
        <div className={`content ${page === 'map' ? 'content-map' : ''}`}>
          <Suspense fallback={<div className="spinner" />}>
            <Page sub={sub} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}

export default function GameShell({ worldId, page, sub, session }: { worldId: string; page: string; sub?: string; session: Session }) {
  const [k] = useState(0);
  return (
    <GameProvider key={k} worldId={worldId} userId={session.user.id}>
      <Shell page={page} sub={sub} />
    </GameProvider>
  );
}
