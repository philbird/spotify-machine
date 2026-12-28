import express from 'express';
import { config } from '../../config.js';
import { authorizeUrl, clearTokens, exchangeCodeForTokens, getStoredTokens, newState } from '../../spotify/auth.js';
import { getCurrentUser } from '../../spotify/fetchers.js';

export const authRouter = express.Router();

const STATE_TTL_MS = 10 * 60_000;

// state -> issued-at. A sign-in that is not finished within the TTL is refused.
const pendingStates = new Map<string, number>();
// States already exchanged, so finishing the same sign-in twice (the redirect landed
// and the address was also pasted) is a no-op instead of an error.
const completedStates = new Set<string>();

/** The redirect Spotify sent back is unusable; the message is safe to show the user. */
class AuthResponseError extends Error {}

function issueState(): string {
  const now = Date.now();
  for (const [state, issuedAt] of pendingStates) {
    if (now - issuedAt > STATE_TTL_MS) pendingStates.delete(state);
  }
  const state = newState();
  pendingStates.set(state, now);
  return state;
}

/** Finish a sign-in from the query string Spotify appended to the redirect URI. */
async function completeAuth(params: URLSearchParams): Promise<void> {
  const error = params.get('error');
  if (error) throw new AuthResponseError(`Spotify refused the sign-in: ${error}`);
  const code = params.get('code');
  const state = params.get('state');
  if (!code || !state) throw new AuthResponseError('That address has no Spotify sign-in code in it.');
  if (completedStates.has(state)) return;
  const issuedAt = pendingStates.get(state);
  if (issuedAt === undefined || Date.now() - issuedAt > STATE_TTL_MS) {
    throw new AuthResponseError('This sign-in has expired. Start it again.');
  }
  // The stored tokens are only replaced once the exchange succeeds, so a failed
  // reauthentication leaves the existing connection working.
  await exchangeCodeForTokens(code);
  pendingStates.delete(state);
  completedStates.add(state);
}

authRouter.get('/login', (req, res) => {
  const state = issueState();
  res.json({
    url: authorizeUrl(state, { showDialog: req.query.reauth === '1' }),
    redirectUri: config.spotify.redirectUri,
  });
});

authRouter.get('/callback', async (req, res, next) => {
  try {
    await completeAuth(new URL(req.originalUrl, config.spotify.redirectUri).searchParams);
    res.redirect('/?auth=ok');
  } catch (err) {
    if (err instanceof AuthResponseError) return res.status(400).send(err.message);
    next(err);
  }
});

// For a browser that cannot reach the redirect URI (e.g. the UI opened over Tailscale
// while Spotify redirects to 127.0.0.1): the user pastes the address Spotify sent
// their browser to, and the code is taken from it.
authRouter.post('/complete', async (req, res, next) => {
  try {
    const pasted = typeof req.body?.redirectUrl === 'string' ? req.body.redirectUrl.trim() : '';
    if (!pasted) throw new AuthResponseError('Paste the address Spotify sent your browser to.');
    let params: URLSearchParams;
    try {
      params = new URL(pasted, config.spotify.redirectUri).searchParams;
    } catch {
      throw new AuthResponseError('That does not look like a web address.');
    }
    await completeAuth(params);
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof AuthResponseError) return res.status(400).json({ error: err.message });
    next(err);
  }
});

authRouter.get('/status', async (_req, res, next) => {
  try {
    const tokens = getStoredTokens();
    if (!tokens) return res.json({ connected: false });
    try {
      const user = await getCurrentUser();
      res.json({ connected: true, user: { id: user.id, displayName: user.display_name } });
    } catch (err) {
      // Tokens are stored but unusable right now (revoked refresh token, network down).
      res.json({ connected: true, user: null, error: err instanceof Error ? err.message : String(err) });
    }
  } catch (err) {
    next(err);
  }
});

authRouter.post('/disconnect', (_req, res) => {
  clearTokens();
  res.json({ ok: true });
});
