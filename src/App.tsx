import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase, supabaseConfigured } from './lib/supabase';
import { matchPath, navigate, usePath } from './lib/router';
import Login from './pages/Login';
import Lobby from './pages/Lobby';
import GameShell from './pages/GameShell';

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [checked, setChecked] = useState(false);
  const path = usePath();

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setChecked(true);
      // Remove the one-time OAuth ?code= from the address bar after sign-in
      if (window.location.search.includes('code=')) {
        window.history.replaceState(null, '', window.location.pathname + window.location.hash);
      }
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  if (!supabaseConfigured) {
    return (
      <div className="center-page">
        <div className="card narrow">
          <h2>Configuration needed</h2>
          <p>
            This build has no Supabase connection. Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> (as
            GitHub repository variables for deployment, or in <code>.env.local</code> for local development). See README, step 9.
          </p>
        </div>
      </div>
    );
  }
  if (!checked) return <div className="center-page"><div className="spinner" /></div>;
  if (!session) return <Login />;

  const world = matchPath('/world/:id', path) ?? matchPath('/world/:id/:page', path) ?? matchPath('/world/:id/:page/:sub', path);
  if (world) return <GameShell key={world.id} worldId={world.id} page={world.page ?? 'dashboard'} sub={world.sub} session={session} />;
  if (path !== '/' && !path.startsWith('/lobby')) navigate('/');
  return <Lobby session={session} />;
}
