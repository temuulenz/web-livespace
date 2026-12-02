import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, startServer } from './support/server.mjs';
import { verifyTenantPermissions } from './support/tenant-permissions.mjs';
import { createTemplateStore } from '../server/services/templates.mjs';

test('Node role and resource ownership matrix matches the Worker scenarios', async () => {
  const server = await startServer();
  try {
    const admin = server.client();
    assert.equal((await admin.post('/api/v1/auth/login', ADMIN)).status, 200);
    await verifyTenantPermissions(server.origin, admin.cookie);
  } finally { await server.stop(); }
});

test('template storage checks authorization after reading and before writing', async () => {
  const values = new Map();
  let revoked = false;
  const kv = {
    get: async key => {
      if (key === 'templates:index') revoked = true;
      return values.get(key);
    },
    put: async (key, value) => values.set(key, value),
    list: async () => ({ keys: [] })
  };
  const fail = (status, code, message) => { throw Object.assign(Error(message), { status, code }); };
  const templates = createTemplateStore({ kv, fail });
  await assert.rejects(templates.create({ id: 'fixture', name: 'Fixture', base: 'minimal' }, () => {
    if (revoked) fail(401, 'unauthorized', 'Sign in required');
  }), { code: 'unauthorized' });
  assert.equal(values.size, 0);
});
