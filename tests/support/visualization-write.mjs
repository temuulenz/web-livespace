import assert from 'node:assert/strict';

const layoutBytes = 256 * 1024;
const requestBytes = 272 * 1024;

function makePlans() {
  return {
    version: 2,
    plans: [
      { id: 'upper', name: 'Upper hall', floor: 2, layout: { preset: 'artistic' } },
      { id: 'main', name: 'Main hall', floor: 1, layout: { preset: 'minimal', overrides: { door: null, vip: null } } }
    ]
  };
}

export async function verifyVisualizationWrites(origin, adminCookie) {
  async function request(path, method, data, cookie = adminCookie) {
    const response = await fetch(origin + '/api/v1' + path, { method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      ...(data === undefined ? {} : { body: typeof data === 'string' ? data : JSON.stringify(data) })
    });
    return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const created = await request('/admin/cafes', 'POST', { name: 'Visualization write fixture' });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const cafe = '/admin/cafes/' + created.data.cafe.id;
  const path = cafe + '/visualization';
  const read = async () => (await request(cafe, 'GET')).data.cafe.visualization;
  const user = await request('/auth/register', 'POST',
    { email: 'layout-integrity@example.invalid', password: 'layout-test-password', name: 'Non-admin' }, null);
  assert.equal(user.status, 201);
  const input = { status: 'in_progress', layout: makePlans(), notes: 'Keep these notes' };
  assert.equal((await request(path, 'PUT', input, null)).status, 401);
  assert.equal((await request(path, 'PUT', input, user.cookie)).status, 403);
  assert.equal((await request(path, 'PUT', { status: 'ready', layout: null })).status, 400);

  const initial = await request(path, 'PUT', input);
  assert.equal(initial.status, 200);
  const saved = initial.data.visualization;
  assert.equal(saved.status, 'in_progress');
  assert.deepEqual(saved.layout.plans.map(plan => plan.id), ['main', 'upper']);
  assert.deepEqual(saved.layout.plans[0].layout.overrides, { door: null, vip: null });
  assert.deepEqual(await read(), saved);

  const duplicate = makePlans();
  duplicate.plans[0].id = duplicate.plans[1].id;
  const malformedInner = makePlans();
  malformedInner.plans[0].layout = { version: 2, plans: 'not an array' };
  for (const layout of [
    duplicate, malformedInner, { version: 2, plans: [] }, { version: 2 }, { plans: [] },
    { version: 3, plans: [] }, [], false, 0, '', { preset: { toString: null } }
  ]) {
    const response = await request(path, 'PUT', { status: 'not_started', layout, notes: 'Must not be saved' });
    assert.equal(response.status, 400, JSON.stringify(response.data));
    assert.equal(response.data.error.code, 'bad_request');
    assert.deepEqual(await read(), saved);
  }
  const keep = await request(path, 'PUT', { status: 'in_progress', layout: null });
  assert.equal(keep.status, 200);
  assert.deepEqual(keep.data.visualization.layout, saved.layout);
  const statusOnly = await request(path, 'PUT', { status: 'ready' });
  assert.equal(statusOnly.status, 200);
  assert.deepEqual(statusOnly.data.visualization.layout, saved.layout);

  const layout = { ...makePlans(), padding: '' };
  layout.padding = 'x'.repeat(layoutBytes - Buffer.byteLength(JSON.stringify(layout)));
  assert.equal(Buffer.byteLength(JSON.stringify(layout)), layoutBytes);
  const payload = JSON.stringify({ status: 'ready', layout, notes: '\u0000'.repeat(2000), generator: 'manual' });
  assert.ok(Buffer.byteLength(payload) > layoutBytes);
  const boundary = payload.padEnd(requestBytes, ' ');
  const atLimit = await request(path, 'PUT', boundary);
  assert.equal(atLimit.status, 200);
  assert.deepEqual(atLimit.data.visualization.layout, saved.layout);
  assert.equal(atLimit.data.visualization.notes.length, 2000);
  assert.equal((await request(path, 'PUT', boundary + ' ')).status, 413);
  layout.padding += 'x';
  assert.equal((await request(path, 'PUT', { status: 'in_progress', layout })).status, 400);
  assert.deepEqual(await read(), atLimit.data.visualization);

  // A partial request body must not pin the earlier revision of the plan.
  const { request: openRequest } = await import('node:http');
  let slow;
  const completed = new Promise((resolve, reject) => {
    slow = openRequest(origin + '/api/v1' + path, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: adminCookie }
    }, response => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    });
    slow.on('error', reject);
    slow.write('{"status":"');
  });
  try {
    await new Promise(resolve => setTimeout(resolve, 100));
    const newer = await request(path, 'PUT', { status: 'ready', layout: { preset: 'artistic' }, notes: 'New revision' });
    assert.equal(newer.status, 200);
    slow.end('in_progress"}');
    assert.equal(await completed, 200);
    const after = await read();
    assert.deepEqual(after.layout, newer.data.visualization.layout);
    assert.equal(after.notes, 'New revision');
  } finally {
    slow.destroy();
    await completed.catch(() => {});
  }

  // The generic admin PATCH still uses its original 64 KiB body limit.
  const oversizedPatch = JSON.stringify({ name: 'Must not be saved' }).padEnd(64 * 1024 + 1, ' ');
  try {
    assert.equal((await request(cafe, 'PATCH', oversizedPatch)).status, 413);
  } catch (error) {
    // Node's default reader destroys the connection when the old limit is exceeded.
    assert.ok(['UND_ERR_SOCKET', 'ECONNRESET'].includes(error.cause?.code), String(error));
  }
  assert.equal((await request(cafe, 'GET')).data.cafe.name, 'Visualization write fixture');
}
