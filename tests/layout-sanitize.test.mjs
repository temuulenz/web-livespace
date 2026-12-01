// Several floor plans per café — backend part: the shared sanitizer (old layouts unchanged,
// v2 limits) and save → read on the real Node server with a throw-away database.
import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeLayout } from '../server/services/visualization.mjs';
import { sanitizeLayout as sanitizeLayoutV1 } from './fixtures/visualization-sanitize-v1.mjs';
import { PLAN_LIMITS, sanitizePlans } from '../js/simulation/layout-sanitize.js';
import { LAYOUTS, DEMO_LAYOUT, DESIGNS, resolveLayout, arrangementOf } from '../js/simulation/layouts.js';
import { sanitizeItems } from '../js/simulation/catalog.js';
import { ADMIN, startServer } from './support/server.mjs';
import { verifyVisualizationWrites } from './support/visualization-write.mjs';

// Every kind of layout that exists today: seeded demo cafés, old preset names, the templates as the
// editor exports them, the design files, and a deterministic set of random, partly invalid configs.
function oldInputs() {
  const list = [null, undefined, 'minimal', 42, [], {}, { preset: 'nope' }];
  for (const preset of [...new Set(Object.values(DEMO_LAYOUT)), 'classic', 'library', 'workspace', 'social', 'lounge', 'legacy']) list.push({ preset, overrides: {} });
  for (const id of Object.keys(LAYOUTS)) list.push({ preset: id, overrides: arrangementOf(resolveLayout(id)) });
  for (const design of Object.values(DESIGNS)) list.push(JSON.parse(JSON.stringify(design.layout)));
  let seed = 7; const r = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const n = (lo, hi) => Math.round(lo + r() * (hi - lo)), any = () => [n(-50, 850), 'x', null, NaN, Infinity][n(0, 4)];
  for (let i = 0; i < 300; i++) list.push({
    preset: ['minimal', 'artistic', 'legacy', 'classic', 'zzz'][n(0, 4)],
    overrides: {
      plants: Array.from({ length: n(0, 4) }, () => [n(0, 800), n(0, 520), n(0, 50)]),
      round: Array.from({ length: n(0, 3) }, () => ({ x: n(0, 800), y: n(0, 520), dirs: ['NESW', 'NS', 'Q', ''][n(0, 3)], zone: ['t1', 'x'][n(0, 1)], name: r() < .5 ? 'Ширээ' : undefined })),
      long: Array.from({ length: n(0, 2) }, () => ({ x: n(0, 700), y: n(0, 480), w: n(20, 300), seats: [n(0, 800), n(0, 800)], label: r() < .5 ? [n(0, 800), n(0, 500)] : 'x' })),
      sofas: Array.from({ length: n(0, 2) }, () => ({ x: n(0, 700), y: n(0, 500), w: n(50, 200), seats: [n(0, 800)], sensor: r() < .5, table: [n(0, 800), n(0, 500)] })),
      chairs: Array.from({ length: n(0, 3) }, () => ({ x: n(0, 800), y: any(), dir: ['N', 'E', 'X'][n(0, 2)] })),
      shelves: Array.from({ length: n(0, 2) }, () => ({ x: n(0, 800), y: n(0, 520), w: n(-5, 40), h: n(-5, 200) })),
      rug: [null, [n(0, 400), n(0, 300), n(50, 300), n(50, 200)], 'x', undefined][n(0, 3)],
      windowBar: [null, undefined, { x: n(0, 400), w: n(100, 400), stools: [n(0, 800)], label: [n(0, 800), n(0, 200)] }][n(0, 2)],
      counter: [undefined, { x: any(), y: n(0, 300) }, { x: n(0, 800), y: n(0, 300) }][n(0, 2)]
    }
  });
  return list;
}
// The newer fields, removed again: what is left must equal the old function's output.
function classicPart(saved) {
  if (!saved) return saved;
  const overrides = { ...saved.overrides };
  for (const key of ['door', 'windows', 'cuts', 'vip']) delete overrides[key];
  if (overrides.counter) overrides.counter = { x: overrides.counter.x, y: overrides.counter.y };
  return { preset: saved.preset, overrides };
}

test('old layouts: the classic part is exactly the old output, and stored layouts are saved byte for byte as before', () => {
  const inputs = oldInputs();
  assert.ok(inputs.length > 300);
  for (const input of inputs) {
    const before = sanitizeLayoutV1(input), after = sanitizeLayout(input);
    assert.deepEqual(classicPart(after), before, JSON.stringify(input)?.slice(0, 200));
    // Everything in the database today went through the old function, so it is stored again unchanged.
    if (before) {
      assert.deepEqual(sanitizeLayout(before), before);
      assert.equal(JSON.stringify(sanitizeLayout(before)), JSON.stringify(before));
    }
  }
});

test('one plan keeps the room, counter size, look and free-form items; unknown item types are dropped', () => {
  const design = DESIGNS['sunny-day'].layout;
  const saved = sanitizeLayout(design);
  assert.equal(saved.version, undefined, 'one plan stays in the old format');
  assert.deepEqual(saved.look, design.look);
  assert.deepEqual(saved.items, sanitizeItems(design.items));
  assert.deepEqual(saved.overrides.door, design.overrides.door);
  assert.deepEqual(saved.overrides.windows, design.overrides.windows);
  assert.equal(saved.overrides.cuts, null); assert.equal(saved.overrides.vip, null);
  assert.deepEqual(sanitizeLayout(saved), saved, 'saving the saved layout again changes nothing');
  const odd = sanitizeLayout({ preset: 'minimal', items: [{ type: 'rocket', x: 1, y: 1 }, { type: 'plant', x: 9999, y: 10 }], look: { name: 'L', floor: '#112233', evil: '<script>' }, overrides: { vip: { x: 100, y: 100, w: 200, h: 120, name: 'VIP', extra: 1 }, door: { side: 'up', at: 3 } } });
  assert.deepEqual(odd.items.map(i => [i.type, i.x]), [['plant', 800]]);
  assert.deepEqual(odd.look, { name: 'L', floor: '#112233' });
  assert.deepEqual(odd.overrides.vip, { x: 100, y: 100, w: 200, h: 120, name: 'VIP' });
  assert.equal('door' in odd.overrides, false);
});

const v2 = () => ({
  version: 2,
  plans: [
    { id: 'upstairs', name: 'Upstairs', floor: 2, order: 0, layout: { preset: 'artistic', overrides: { door: { side: 'left', at: 120 } }, items: [{ id: 'st', type: 'stairs', x: 110, y: 120 }] } },
    { id: 'hall-b', name: 'Hall B', floor: 1, order: 1, layout: { preset: 'minimal', overrides: {}, items: [{ id: 'w1', type: 'wall', x: 400, y: 260, w: 12, h: 300, rot: 0 }] } },
    { id: 'hall-a', name: ' Hall A ', floor: 1, order: 0, layout: { preset: 'minimal', overrides: { plants: [[100, 100, 10]] }, look: { name: 'A', floor: '#EEE9E0' } } }
  ]
});

test('several plans: accepted, sorted by floor then order, each plan checked like one plan', () => {
  const input = v2(), saved = sanitizeLayout(input);
  assert.equal(saved.version, 2);
  assert.deepEqual(saved.plans.map(p => [p.id, p.name, p.floor, p.order]), [['hall-a', 'Hall A', 1, 0], ['hall-b', 'Hall B', 1, 1], ['upstairs', 'Upstairs', 2, 2]]);
  for (const plan of saved.plans) assert.deepEqual(plan.layout, sanitizeLayout(input.plans.find(p => p.id === plan.id).layout));
  assert.equal(saved.plans[2].layout.items[0].type, 'stairs');
  assert.deepEqual(sanitizeLayout(saved), saved, 'stable when saved again');
  assert.deepEqual(Object.keys(saved), ['version', 'plans'], 'nothing else is stored');
});

test('several plans: bad input is rejected', () => {
  const bad = mutate => { const layout = v2(); mutate(layout); return sanitizeLayout(layout); };
  assert.equal(bad(l => { l.plans = []; }), null, 'no plans');
  assert.equal(bad(l => { l.plans = Array.from({ length: PLAN_LIMITS.plans + 1 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, floor: 1, layout: { preset: 'minimal' } })); }), null, 'too many plans');
  assert.equal(bad(l => { l.plans[1].id = 'hall-a'; }), null, 'duplicate ids');
  assert.equal(bad(l => { l.plans[0].id = 'Hall A'; }), null, 'id format');
  assert.equal(bad(l => { l.plans[0].id = 'a'.repeat(25); }), null, 'id length');
  for (const floor of [10, -2, 1.5, '1', null]) assert.equal(bad(l => { l.plans[0].floor = floor; }), null, `floor ${floor}`);
  assert.equal(bad(l => { l.plans[0].name = '   '; }), null, 'empty name');
  assert.equal(bad(l => { l.plans[0].name = 'x'.repeat(41); }), null, 'name too long');
  assert.equal(bad(l => { l.plans[0].layout = null; }), null, 'missing plan layout');
  assert.equal(bad(l => { l.plans[0].layout = v2(); }), null, 'plans inside a plan');
  assert.equal(bad(l => { l.plans[0].layout.junk = 'x'.repeat(PLAN_LIMITS.bytes); }), null, 'over 256 KB');
  assert.equal(PLAN_LIMITS.plans, 6);
  // Exactly six plans and the longest names are fine.
  const six = { version: 2, plans: Array.from({ length: 6 }, (_, i) => ({ id: `p-${i}`, name: 'n'.repeat(40), floor: i - 1, layout: { preset: 'minimal' } })) };
  assert.equal(sanitizeLayout(six).plans.length, 6);
  assert.equal(sanitizePlans({ preset: 'minimal' }, x => x), null);
});

test('save → read on the Node server: one plan and three plans, the public view passes the layout through', async () => {
  const server = await startServer();
  try {
    const admin = server.client();
    assert.equal((await admin.post('/api/v1/auth/login', ADMIN)).status, 200);
    const one = { preset: 'minimal', overrides: { door: { side: 'bottom', at: 300 } }, look: { name: 'Тест', floor: '#EEE9E0' }, items: [{ id: 'b1', type: 'bench', x: 300, y: 300 }] };
    let res = await admin.put('/api/v1/admin/cafes/A/visualization', { status: 'ready', layout: one });
    assert.equal(res.status, 200);
    assert.deepEqual(res.data.visualization.layout, sanitizeLayout(one));
    assert.equal(res.data.visualization.layout.items[0].type, 'bench');
    res = await admin.put('/api/v1/admin/cafes/A/visualization', { status: 'ready', layout: v2() });
    assert.equal(res.status, 200);
    const read = (await admin.get('/api/v1/admin/cafes/A')).data.cafe.visualization;
    assert.equal(read.status, 'ready');
    assert.deepEqual(read.layout, sanitizeLayout(v2()));
    const pub = (await server.client().get('/api/v1/cafes/A')).data;
    assert.deepEqual((pub.cafe || pub).visualization.layout, sanitizeLayout(v2()));
    // Status only: the stored plans stay.
    res = await admin.put('/api/v1/admin/cafes/A/visualization', { status: 'in_progress' });
    assert.deepEqual(res.data.visualization.layout, sanitizeLayout(v2()));
    // A ready visualization with a rejected layout is refused, as before for an unusable layout.
    const broken = v2(); broken.plans[1].id = 'hall-a';
    assert.equal((await admin.put('/api/v1/admin/cafes/A/visualization', { status: 'ready', layout: broken })).status, 400);
  } finally { await server.stop(); }
});

test('Node visualization writes preserve existing data and enforce the layout and request limits', async () => {
  const server = await startServer();
  try {
    const admin = server.client();
    assert.equal((await admin.post('/api/v1/auth/login', ADMIN)).status, 200);
    await verifyVisualizationWrites(server.origin, admin.cookie);
  } finally { await server.stop(); }
});
