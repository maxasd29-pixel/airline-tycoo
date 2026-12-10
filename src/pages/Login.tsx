import { useState } from 'react';
import { supabase } from '../lib/supabase';

export default function Login() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signIn = async () => {
    setBusy(true);
    setError(null);
    const redirectTo = window.location.origin + import.meta.env.BASE_URL;
    const { error } = await supabase.auth.signInWithOAuth({ provider: 'github', options: { redirectTo } });
    if (error) {
      setError(error.message);
      setBusy(false);
    }
  };
  return (
    <div className="center-page login">
      <div className="login-card">
        <div className="brand-big">
          <svg viewBox="0 0 64 64" width="56" height="56"><path d="M32 6l5 19 20 8-20 6-5 19-5-19-20-6 20-8z" fill="var(--accent)" /></svg>
          <div>
            <h1>Global Airline Tycoon</h1>
            <p className="muted">A persistent multiplayer airline world for you and your friends.</p>
          </div>
        </div>
        <ul className="bullets">
          <li>Real airports from your merged database and real aircraft types</li>
          <li>Pocket-Planes-style dispatch that grows into automated scheduled networks</li>
          <li>Flights keep operating on the server while you are away</li>
        </ul>
        <button className="primary big" disabled={busy} onClick={signIn}>
          {busy ? 'Redirecting to GitHub...' : 'Sign in with GitHub'}
        </button>
        {error && <div className="error">{error}</div>}
        <p className="fine">Private game: worlds are invite-only and the world owner approves every member.</p>
      </div>
    </div>
  );
}
