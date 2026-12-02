import test from 'node:test';
import assert from 'node:assert/strict';
import { createWindowLimiter } from '../shared/rate-limit.mjs';
import { createQuotaAdmission, meterReads } from '../cloudflare/quota-admission.mjs';
import { body, error, first } from '../cloudflare/core.mjs';
import { clientAddress } from '../server/lib/auth.mjs';
import { startServer } from './support/server.mjs';

test('source limits reject new keys at capacity, retain active windows and recover', () => {
  let now = 0;
  const allow = createWindowLimiter({ clock: () => now, capacity: 2 });
  assert.equal(allow('source-one', 2, 5000), 0);
  assert.equal(allow('source-two', 2, 1000), 0);
  assert.equal(allow('source-three', 2, 5000), 1);
  assert.equal(allow('source-one', 2, 5000), 0);
  assert.equal(allow('source-one', 2, 5000), 5);
  now = 1000;
  assert.equal(allow('source-three', 2, 5000), 0);
  assert.equal(allow('source-one', 2, 5000), 4);
});

test('shared admission charges concurrent work once and holds observed row budgets', async () => {
  let now = 86_399_000;
  const admit = createQuotaAdmission({
    clock: () => now,
    policies: { reads: { window: 1000, requests: 3, concurrent: 1, dailyReads: 5 } }
  });
  let finish, reads = 0;
  const gate = new Promise(resolve => { finish = resolve; });
  const db = { prepare: () => ({ bind: () => ({ all: async () => {
    reads++;
    return { meta: { rows_read: 5 }, results: [{ fixture: true }] };
  } }) }) };
  const held = admit('reads', async observe => { await gate; return first(meterReads(db, observe), 'SELECT fixture'); });
  for (const _source of ['fixture-a', 'fixture-b']) {
    await assert.rejects(admit('reads', () => assert.fail('operation must stay untouched')),
      failure => error(failure).headers.get('Retry-After') === '1');
  }
  finish();
  assert.deepEqual(await held, { fixture: true });
  assert.equal(reads, 1);
  await assert.rejects(admit('reads', () => assert.fail('daily limit must precede the query')),
    { status: 429, retryAfter: 1 });
  assert.equal(reads, 1);
  now = 86_400_000;
  await assert.rejects(admit('reads', async () => { throw new Error('synthetic backend failure'); }), /synthetic/);
  assert.equal(await admit('reads', () => 'recovered'), 'recovered');
  assert.equal(await admit('reads', () => 'third'), 'third');
  await assert.rejects(admit('reads', () => assert.fail('window must remain exhausted')), { status: 429 });
});

test('Worker JSON preserves size and media validation with sanitized invalid body errors', async () => {
  const request = (input, type = 'application/json', headers = {}) =>
    new Request('https://example.invalid/', { method: 'POST', headers: { 'Content-Type': type, ...headers }, body: input });
  assert.deepEqual(await body(request('{"valid":true}', 'application/json; charset=UTF-8')), { valid: true });
  await assert.rejects(body(request(Buffer.from([0x22, 0xc0, 0x22]))), { status: 400 });
  await assert.rejects(body(request('{}', 'text/plain')), { status: 415 });
  await assert.rejects(body(request('{}', 'application/json', { 'Content-Length': '200' }), 50), { status: 413 });
  await assert.rejects(body(request('{"large":true}'), 10), { status: 413 });
  const broken = new ReadableStream({ start(controller) { controller.error(new Error('private fixture diagnostic')); } });
  const interrupted = new Request('https://example.invalid/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: broken, duplex: 'half' });
  await assert.rejects(body(interrupted), { status: 400, message: 'Incomplete request body' });
});

test('Node trusts only the approved proxy-side address and returns Retry-After on source limits', async () => {
  const req = { socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '198.51.100.7, 192.0.2.11' } };
  assert.equal(clientAddress(req, false), '127.0.0.1');
  assert.equal(clientAddress(req, true), '192.0.2.11');
  req.headers['x-forwarded-for'] = 'unexpected';
  assert.equal(clientAddress(req, true), '127.0.0.1');
  const server = await startServer();
  try {
    const client = server.client();
    for (let i = 0; i < 20; i++) assert.equal((await client.post('/api/v1/auth/login', {})).status, 401);
    const rejected = await client.post('/api/v1/auth/login', {});
    assert.equal(rejected.status, 429);
    assert.equal(rejected.data.error.code, 'rate_limited');
    assert.ok(Number(rejected.headers.get('retry-after')) > 0);
    assert.equal((await client.get('/api/v1/health')).status, 200);
  } finally { await server.stop(); }
});
