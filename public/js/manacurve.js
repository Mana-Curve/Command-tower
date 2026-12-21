// Mana Curve link: sign in with your Mana Curve account and bring its saved decks to the table.
// Mana Curve keeps decks in Supabase. The browser talks to Supabase directly, so your password
// never passes through the Command Tower server. Row-level security limits you to your own decks.

const SESSION_KEY = 'ct.manaCurve.session';
let config = null;

async function getConfig() {
  if (config) return config;
  const res = await fetch('/api/config');
  const data = await res.json();
  config = data.manaCurve;
  return config;
}

function readSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  } catch {
    return null;
  }
}
function writeSession(s) {
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch {}
}

function errorText(data, fallback) {
  const raw = (data && (data.error_description || data.msg || data.message || data.error)) || '';
  if (/invalid login credentials|invalid_grant|invalid_credentials/i.test(raw)) return 'That email and password don’t match a Mana Curve account.';
  if (/email not confirmed/i.test(raw)) return 'Confirm your email first (check your inbox for the Mana Curve message), then sign in.';
  return raw || fallback;
}

async function authRequest(grant, body) {
  const cfg = await getConfig();
  let res;
  try {
    res = await fetch(`${cfg.url}/auth/v1/token?grant_type=${grant}`, {
      method: 'POST',
      headers: { apikey: cfg.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Couldn’t reach Mana Curve. Check your connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(errorText(data, 'Mana Curve sign-in failed. Try again.'));
  const session = {
    access: data.access_token,
    refresh: data.refresh_token,
    expiresAt: data.expires_at ? data.expires_at * 1000 : Date.now() + (data.expires_in || 3600) * 1000,
    email: (data.user && data.user.email) || body.email || '',
  };
  writeSession(session);
  return session;
}

export const manaCurve = {
  session: readSession,
  async signIn(email, password) {
    return authRequest('password', { email: String(email).trim(), password });
  },
  signOut() {
    writeSession(null);
  },
  // a valid session, refreshing it when it's about to expire; null when signed out
  async ensureSession() {
    const s = readSession();
    if (!s) return null;
    if (s.expiresAt - 60e3 > Date.now()) return s;
    try {
      return await authRequest('refresh_token', { refresh_token: s.refresh });
    } catch {
      writeSession(null);
      return null;
    }
  },
  async rest(path) {
    const s = await this.ensureSession();
    if (!s) throw Object.assign(new Error('Sign in to Mana Curve first.'), { signedOut: true });
    const cfg = await getConfig();
    let res;
    try {
      res = await fetch(`${cfg.url}/rest/v1/${path}`, { headers: { apikey: cfg.key, Authorization: `Bearer ${s.access}`, Accept: 'application/json' } });
    } catch {
      throw new Error('Couldn’t reach Mana Curve. Check your connection and try again.');
    }
    if (res.status === 401) {
      writeSession(null);
      throw Object.assign(new Error('Your Mana Curve sign-in expired. Sign in again.'), { signedOut: true });
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(errorText(data, `Mana Curve answered ${res.status}.`));
    return data;
  },
  // your saved decks, newest first
  async listDecks() {
    const rows = await this.rest('saved_decks?select=id,title,saved_at,data&order=saved_at.desc&limit=200');
    return (rows || []).filter((r) => r && r.data && Array.isArray(r.data.cards));
  },
  async getDeck(id) {
    const rows = await this.rest(`saved_decks?select=id,title,saved_at,data&id=eq.${encodeURIComponent(id)}&limit=1`);
    if (!rows || !rows[0]) throw new Error('That deck isn’t in your Mana Curve account anymore.');
    return rows[0];
  },
};

// A Mana Curve deck as a plain decklist Command Tower can resolve (sideboard left out).
export function manaCurveText(row) {
  const cards = row.data.cards || [];
  const line = (c) => `${Math.max(1, parseInt(c.quantity, 10) || 1)} ${String(c.name || '').trim()}`;
  const cmd = cards.filter((c) => c.zone === 'commander' && c.name).map(line);
  const main = cards.filter((c) => (c.zone === 'main' || !c.zone) && c.name).map(line);
  return [...(cmd.length ? ['Commander', ...cmd, ''] : []), 'Deck', ...main].join('\n');
}

export function manaCurveCount(row) {
  return (row.data.cards || []).filter((c) => c.zone !== 'sideboard').reduce((n, c) => n + (parseInt(c.quantity, 10) || 1), 0);
}
