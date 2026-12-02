import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { test } from 'node:test';
import { ADMIN, startServer } from './support/server.mjs';
import { createLoginVerifier } from '../server/services/login-security.mjs';
import { sha256, verifyPassword } from '../server/lib/auth.mjs';
import { error as workerError, startSession } from '../cloudflare/core.mjs';

test('request parse rejection, invalid encoding, bounded JSON and incomplete bodies leave Node healthy', async t => {
  const server = await startServer();
  try {
    // Exercise the parser failure contract without special request-target syntax.
    const parse = t.mock.method(URL, 'parse', () => null);
    try {
      const response = await server.client().get('/api/v1/health');
      assert.equal(response.status, 400);
      assert.deepEqual(response.data, { error: { code: 'bad_request', message: 'Invalid request URL' } });
      assert.match(response.headers.get('x-request-id'), /^[\da-f-]{36}$/);
    } finally { parse.mock.restore(); }

    assert.equal((await server.client().get('/api/v1/cafes/fixture%ZZ')).status, 400);
    const post = body => fetch(server.origin + '/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    for (const body of ['{"email":', Buffer.from([0x22, 0xc0, 0x22])]) {
      const response = await post(body);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: { code: 'bad_request', message: 'Malformed JSON' } });
    }
    const tooLarge = await post(JSON.stringify({ note: 'x'.repeat(64 * 1024) }));
    assert.equal(tooLarge.status, 413);
    assert.equal((await tooLarge.json()).error.code, 'payload_too_large');
    assert.equal(tooLarge.headers.get('connection'), 'close');

    const handling = once(server.app.server, 'request');
    const partial = request(server.origin + '/api/v1/auth/login', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': 100 } });
    partial.on('error', () => {});
    partial.write('{"email":');
    const [incoming] = await handling;
    const closed = once(incoming, 'close').catch(error => {
      if (error.code !== 'ECONNRESET') throw error;
    });
    // Listen for completion on the client after the server received the headers.
    const clientClosed = new Promise(resolve => partial.once('close', resolve));
    partial.destroy();
    await Promise.all([clientClosed, closed]);
    assert.equal((await server.client().get('/api/v1/health')).status, 200);
  } finally { await server.stop(); }
});

test('shared login verification normalizes accounts, bounds work and uses a dummy verifier', async () => {
  let time = 0;
  const login = createLoginVerifier({ clock: () => time });
  const checks = [];
  const known = { id: 'fixture', password_hash: 'stored-fixture' };
  const disabled = { ...known, disabled_at: '2020-01-01' };
  const adapter = {
    lookup: email => ({ 'known@example.invalid': known, 'disabled@example.invalid': disabled })[email],
    verify: async (password, hash) => { checks.push(hash); return password === 'valid'; },
    onLimit: () => 'limited'
  };
  assert.equal(await login({ email: ' KNOWN@example.invalid ', password: 'valid' }, adapter), known);
  assert.equal(await login({ email: 'unknown@example.invalid', password: 'valid' }, adapter), null);
  assert.equal(await login({ email: 'disabled@example.invalid', password: 'valid' }, adapter), null);
  assert.equal(checks[0], 'stored-fixture');
  assert.equal(checks[1], checks[2]);
  assert.match(checks[1], /^scrypt\$16384\$8\$1\$/);
  assert.equal(await verifyPassword('fixture-password', checks[1]), false);
  assert.equal(await login({ email: 'known@example.invalid', password: {} }, adapter), null);
  assert.equal(checks.length, 3);
  for (let attempt = 1; attempt < 30; attempt++) {
    assert.equal(await login({ email: 'known@example.invalid', password: 'wrong' }, adapter), null);
  }
  assert.equal(await login({ email: 'KNOWN@example.invalid', password: 'valid' }, adapter), 'limited');
  time = 30_000;
  assert.equal(await login({ email: 'known@example.invalid', password: 'valid' }, adapter), known);

  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const pending = Array.from({ length: 4 }, () => login({ email: 'known@example.invalid', password: 'valid' },
    { ...adapter, verify: () => waiting }));
  assert.equal(await login({ email: 'other@example.invalid', password: 'valid' }, adapter), 'limited');
  release(true);
  assert.deepEqual(await Promise.all(pending), Array(4).fill(known));
  assert.equal(await login({ email: 'known@example.invalid', password: 'valid' }, adapter), known);
});

test('trial registration, login privacy, browser CSRF, session rotation, expiry and deletion on Node', async () => {
  const server = await startServer({ publicRegistrationEnabled: false, ownerSelfRegistrationEnabled: false, secureCookies: true });
  try {
    const client = server.client(), admin = server.client(), db = server.app.deps.db;
    const login = '/api/v1/auth/login';
    const user = { email: 'session-fixture@example.invalid', password: 'fixture-session-password' };
    assert.equal((await client.post('/api/v1/auth/register', user)).data.error.code, 'registration_disabled');
    assert.equal((await client.post('/api/v1/auth/register-owner', user)).data.error.code, 'registration_disabled');
    assert.equal((await client.post('/api/v1/admin/users', user)).status, 401);
    assert.equal((await admin.post(login, ADMIN)).status, 200);
    const created = await admin.post('/api/v1/admin/users', user);
    assert.equal(created.status, 201);
    const id = created.data.user.id;
    const wrong = await client.post(login, { ...user, password: 'synthetic-invalid-password' });
    const unknown = await client.post(login, { ...user, email: 'missing@example.invalid' });
    assert.equal(wrong.status, 401);
    assert.deepEqual(unknown.data, wrong.data);
    assert.equal(wrong.headers.get('set-cookie'), null);
    assert.ok(!JSON.stringify(wrong.data).includes('synthetic'));

    const first = await client.post(login, { ...user, email: ' SESSION-FIXTURE@example.invalid ' }, { Cookie: 'ls_session=untrusted-fixture' });
    const cookie = client.cookie;
    assert.equal(first.status, 200);
    assert.match(first.headers.get('set-cookie'), /; SameSite=Lax; Max-Age=2592000; HttpOnly; Secure$/);
    const raw = cookie.slice('ls_session='.length);
    assert.match(raw, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(db.prepare('SELECT user_id FROM sessions WHERE token_hash=?').get(sha256(raw)).user_id, id);
    assert.equal(db.prepare('SELECT user_id FROM sessions WHERE token_hash=?').get(raw), undefined);
    assert.equal((await client.post('/api/v1/auth/logout', {}, { Origin: 'https://example.invalid' })).status, 403);
    assert.equal((await client.get('/api/v1/auth/me')).status, 200);
    assert.equal((await client.post(login, user)).status, 200);
    assert.notEqual(client.cookie, cookie);
    assert.equal((await client.get('/api/v1/auth/me', { Cookie: cookie })).status, 200);
    const current = client.cookie;
    assert.match((await client.post('/api/v1/auth/logout')).headers.get('set-cookie'), /Max-Age=0; HttpOnly; Secure$/);
    assert.equal((await client.get('/api/v1/auth/me', { Cookie: current })).status, 401);
    db.prepare("UPDATE sessions SET expires_at='2000-01-01T00:00:00.000Z' WHERE token_hash=?").run(sha256(raw));
    assert.equal((await client.get('/api/v1/auth/me', { Cookie: cookie })).status, 401);
    await client.post(login, user);
    db.prepare('DELETE FROM users WHERE id=?').run(id);
    assert.equal((await client.get('/api/v1/auth/me')).status, 401);
  } finally { await server.stop(); }
});

test('Worker session issuance uses hashed Secure cookies and sanitizes unexpected errors', async () => {
  let stored;
  const db = { prepare: () => ({ bind: (...args) => {
    [stored] = args;
    return { run: async () => ({ meta: { changes: 1 } }) };
  } }) };
  const cookie = await startSession(db, 'fixture', new Request('https://example.invalid/'));
  assert.match(cookie, /^ls_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
  const raw = cookie.split(';')[0].slice('ls_session='.length);
  assert.equal(stored, sha256(raw));
  const response = workerError(Object.assign(Error('synthetic private SQL detail'), { code: 'SYNTHETIC_DETAIL', details: { token: 'fake-secret' } }));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: { code: 'internal', message: 'Internal server error' } });
});

test('administrator CLI uses protected input and suppresses credential output', async () => {
  const server = await startServer();
  try {
    const email = 'cli-fixture@example.invalid', password = 'synthetic-cli-fixture-password';
    const setup = (args, input) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/create-admin.mjs', email, ...args],
      { env: { ...process.env, LS_DB_FILE: server.config.dbFile }, input, encoding: 'utf8' });
    const rejected = setup([password], '');
    assert.equal(rejected.status, 1);
    assert.ok(!(rejected.stdout + rejected.stderr).includes(password));
    assert.equal(setup(['--password-stdin'], 'short\n').status, 1);
    const created = setup(['--password-stdin'], password + '\n');
    assert.equal(created.status, 0, created.stderr);
    assert.ok(!(created.stdout + created.stderr).includes(password));
    const prior = server.app.deps.db.prepare('SELECT password_hash FROM users WHERE email=?').get(email);
    assert.equal(setup(['--password-stdin'], 'different-fixture-password\n').status, 0);
    assert.equal(server.app.deps.db.prepare('SELECT password_hash FROM users WHERE email=?').get(email).password_hash, prior.password_hash);
    assert.equal((await server.client().post('/api/v1/auth/login', { email, password })).data.user.role, 'admin');
  } finally { await server.stop(); }
});
