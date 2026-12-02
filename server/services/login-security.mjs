import { createHash } from 'node:crypto';

const ACCOUNT_WINDOW_MS = 30_000;
const ACCOUNT_ATTEMPTS = 30;
const MAX_TRACKED_ACCOUNTS = 4096;
const MAX_CONCURRENT = 4;
// Valid scrypt parameters and lengths, used only for accounts that cannot authenticate.
const DUMMY_HASH = `scrypt$16384$8$1$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(64).toString('base64')}`;

export function createLoginVerifier({ clock = Date.now } = {}) {
  const accounts = new Map();
  let pending = 0;

  return async function verifyLogin(input, { lookup, verify, onLimit }) {
    if (typeof input.email !== 'string' || typeof input.password !== 'string' || input.password.length > 200) return null;
    const email = input.email.trim().toLowerCase();
    if (pending >= MAX_CONCURRENT) return onLimit(1);

    const key = createHash('sha256').update(email).digest('hex');
    const now = clock();
    let budget = accounts.get(key);
    if (!budget || budget.until <= now) {
      accounts.delete(key);
      const oldest = accounts.keys().next().value;
      if (accounts.size && accounts.get(oldest).until <= now) accounts.delete(oldest);
      if (accounts.size >= MAX_TRACKED_ACCOUNTS) return onLimit(1);
      budget = { attempts: 0, until: now + ACCOUNT_WINDOW_MS };
      accounts.set(key, budget);
    }
    if (budget.attempts >= ACCOUNT_ATTEMPTS) return onLimit(Math.max(1, Math.ceil((budget.until - now) / 1000)));
    budget.attempts++;
    pending++;

    try {
      const user = await lookup(email);
      const eligible = user && !user.disabled_at;
      const matches = await verify(input.password, eligible ? user.password_hash : DUMMY_HASH);
      return eligible && matches ? user : null;
    } finally {
      pending--;
    }
  };
}
