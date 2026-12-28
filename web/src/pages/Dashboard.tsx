import { useEffect, useState, type FormEvent } from 'react';
import { api, type AuthStatus, type DashboardData } from '../api';

type AuthCard = 'connection' | 'sync';
// A sign-in that this browser cannot finish by itself: Spotify redirects to
// callbackOrigin, which is a different host from the one serving this page.
type RemoteAuth = { card: AuthCard; url: string; callbackOrigin: string };

function RemoteAuthPanel({ flow, onDone, onCancel }: { flow: RemoteAuth; onDone: () => void; onCancel: () => void }) {
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function finish(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.completeAuth(pasted);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
      return;
    }
    onDone();
  }

  return (
    <form className="auth-flow" onSubmit={finish}>
      <ol>
        <li>
          <a href={flow.url} target="_blank" rel="noreferrer">Open Spotify sign-in</a> and approve access.
        </li>
        <li>
          Spotify then sends that tab to an address starting <code>{flow.callbackOrigin}</code>. The page
          will fail to load, which is expected. Copy the whole address from the address bar.
        </li>
        <li>
          Paste the address here:
          <input
            type="text"
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            placeholder={`${flow.callbackOrigin}/api/auth/callback?code=…`}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </li>
      </ol>
      <div className="actions">
        <button type="submit" disabled={busy || !pasted.trim()}>{busy ? 'Finishing…' : 'Finish sign-in'}</button>
        <button type="button" className="secondary" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
      {error && <p style={{ color: 'var(--danger)' }}>{error}</p>}
    </form>
  );
}

export function Dashboard() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [data, setData] = useState<DashboardData | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remoteAuth, setRemoteAuth] = useState<RemoteAuth | null>(null);
  const [authNotice, setAuthNotice] = useState<AuthCard | null>(null);

  async function refresh() {
    const [a, d] = await Promise.all([api.authStatus(), api.dashboard()]);
    setAuth(a);
    setData(d);
  }

  useEffect(() => {
    // The OAuth callback redirects back here with ?auth=ok when this browser could reach it.
    if (new URLSearchParams(window.location.search).get('auth') === 'ok') {
      setAuthNotice('connection');
      window.history.replaceState(null, '', window.location.pathname);
    }
    refresh().catch((e) => setError(String(e)));
  }, []);

  async function startAuth(card: AuthCard, reauth: boolean) {
    setError(null);
    setAuthNotice(null);
    try {
      const { url, redirectUri } = await api.loginUrl(reauth);
      const callbackOrigin = new URL(redirectUri).origin;
      if (callbackOrigin === window.location.origin) {
        window.location.href = url;
        return;
      }
      setRemoteAuth({ card, url, callbackOrigin });
    } catch (e) {
      setError(String(e));
    }
  }

  async function authDone() {
    setAuthNotice(remoteAuth?.card ?? 'connection');
    setRemoteAuth(null);
    await refresh().catch((e) => setError(String(e)));
  }

  function authUi(card: AuthCard) {
    if (remoteAuth?.card === card) {
      return <RemoteAuthPanel flow={remoteAuth} onDone={authDone} onCancel={() => setRemoteAuth(null)} />;
    }
    if (authNotice === card) return <p className="notice">Spotify sign-in complete.</p>;
    return null;
  }

  async function disconnect() {
    await api.disconnect();
    await refresh();
  }

  async function syncNow(kind: 'full' | 'plays' | 'force-full') {
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'full') await api.syncFull();
      else if (kind === 'force-full') await api.syncFull(true);
      else await api.syncPlays();
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <h2>Dashboard</h2>

      <div className="card">
        <strong>Spotify connection</strong>
        <div style={{ marginTop: 8 }}>
          {auth?.connected ? (
            <>
              <span>Connected{auth.user?.displayName ? ` as ${auth.user.displayName}` : ''}</span>
              <button className="secondary" style={{ marginLeft: 12 }} onClick={disconnect}>Disconnect</button>
            </>
          ) : (
            <button onClick={() => startAuth('connection', false)} disabled={remoteAuth !== null}>
              Connect Spotify
            </button>
          )}
        </div>
        {auth?.connected && auth.error && (
          <p style={{ color: 'var(--danger)', marginBottom: 0 }}>
            The stored sign-in is not working: {auth.error}. Use Reauthenticate in the Sync card to sign in again.
          </p>
        )}
        {authUi('connection')}
      </div>

      <div className="row">
        <div className="card">
          <div className="metric">{data?.counts.playlists ?? '—'}</div>
          <div className="metric-label">Playlists</div>
        </div>
        <div className="card">
          <div className="metric">{data?.counts.liked ?? '—'}</div>
          <div className="metric-label">Liked songs</div>
        </div>
        <div className="card">
          <div className="metric">{data?.counts.savedAlbums ?? '—'}</div>
          <div className="metric-label">Saved albums</div>
        </div>
        <div className="card">
          <div className="metric">{data?.counts.tracks ?? '—'}</div>
          <div className="metric-label">Unique tracks</div>
        </div>
        <div className="card">
          <div className="metric">{data?.counts.plays ?? '—'}</div>
          <div className="metric-label">Plays observed</div>
        </div>
      </div>

      <div className="card">
        <strong>Sync</strong>
        <p className="muted" style={{ marginTop: 4 }}>
          Last full sync: {data?.lastFullSync?.finished_at ?? 'never'}<br />
          Last plays poll: {data?.lastPlaysPoll?.finished_at ?? 'never'}
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button onClick={() => syncNow('full')} disabled={!auth?.connected || busy !== null}>
            {busy === 'full' ? 'Syncing…' : 'Full sync now'}
          </button>
          <button
            className="secondary"
            onClick={() => syncNow('force-full')}
            disabled={!auth?.connected || busy !== null}
            title="Re-fetch tracks for every playlist, ignoring snapshot_id. Use this once after a Spotify API change."
          >
            {busy === 'force-full' ? 'Re-syncing…' : 'Force re-sync'}
          </button>
          <button className="secondary" onClick={() => syncNow('plays')} disabled={!auth?.connected || busy !== null}>
            {busy === 'plays' ? 'Polling…' : 'Poll plays now'}
          </button>
          <button
            className="secondary"
            onClick={() => startAuth('sync', true)}
            disabled={!auth?.connected || remoteAuth !== null}
            title="Sign in to Spotify again and replace the stored tokens. Use this when syncs fail with an authentication error."
          >
            Reauthenticate
          </button>
        </div>
        {authUi('sync')}
        {error && <p style={{ color: 'var(--danger)' }}>{error}</p>}
      </div>
    </>
  );
}
