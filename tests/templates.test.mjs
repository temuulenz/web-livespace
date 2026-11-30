// Floor-plan templates: the shared sanitizer, the store with a fake KV and with the file backend,
// index/history, built-in protection, KV failure fallback, templateId in layouts, and the Node routes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkTemplate, applyTemplate, TEMPLATE_LIMITS } from '../js/simulation/template-sanitize.js';
import { createTemplateStore } from '../server/services/templates.mjs';
import { sanitizeLayout } from '../server/services/visualization.mjs';
import { sanitizeLayout as sanitizeLayoutV1 } from './fixtures/visualization-sanitize-v1.mjs';
import { DESIGNS, LAYOUTS, resolveLayout, arrangementOf } from '../js/simulation/layouts.js';
import { ADMIN, startServer } from './support/server.mjs';

class Failure extends Error { constructor(status, code, message) { super(message); Object.assign(this, { status, code }); } }
const fail = (status, code, message) => { throw new Failure(status, code, message); };
const starter = layout => { const clean = sanitizeLayout(layout); return clean && !clean.version ? clean : null; };
const warm = () => ({ id: 'artistic-warm', name: 'Артистик — дулаан', base: 'artistic', look: { floorStyle: 'wood', floor: '#f3e2c7', wall: '#7A3B2E', wood: '#8B5A2B', sofa: '#C0563B', plant: '#4E8B3A', accent: '#E0A030' }, starter: null });
// A KV namespace in memory: string values, optional failure, counts list() calls.
function fakeKV({ broken = false } = {}) {
  const map = new Map(); const kv = { map, lists: 0,
    async get(k) { if (broken) throw new Error('KV down'); return map.has(k) ? map.get(k) : null; },
    async put(k, v) { if (broken) throw new Error('KV down'); assert.equal(typeof v, 'string'); map.set(k, v); },
    async delete(k) { map.delete(k); },
    async list({ prefix }) { kv.lists++; return { keys: [...map.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true }; } };
  return kv;
}

test('template sanitizer: limits, colours, base, starter and size', () => {
  const ok = checkTemplate(warm(), starter);
  assert.deepEqual(ok.template.look, { name: 'Артистик — дулаан', base: 'artistic', floorStyle: 'wood', floor: '#F3E2C7', wall: '#7A3B2E', wood: '#8B5A2B', sofa: '#C0563B', plant: '#4E8B3A', accent: '#E0A030' });
  assert.equal(ok.template.builtIn, false);
  const bad = change => { const t = warm(); change(t); return checkTemplate(t, starter).error; };
  for (const id of ['a', 'Artistic', 'x'.repeat(41), 'a b', 12]) assert.ok(bad(t => { t.id = id; }), `id ${id}`);
  assert.ok(bad(t => { t.name = ' '; })); assert.ok(bad(t => { t.name = 'n'.repeat(TEMPLATE_LIMITS.name + 1); }));
  assert.ok(bad(t => { t.base = 'legacy'; }));
  for (const c of ['red', '#FFF', '#12345G', 'rgba(0,0,0,1)']) assert.ok(bad(t => { t.look.floor = c; }), c);
  assert.ok(bad(t => { t.look.floorStyle = 'carpet'; }));
  assert.ok(bad(t => { t.starter = { version: 2, plans: [] }; }), 'a starter is one plan');
  assert.ok(bad(t => { t.starter = 'x'; }));
  assert.ok(bad(t => { t.junk = 'x'.repeat(TEMPLATE_LIMITS.bytes); }), 'over 64 KB');
  assert.equal(checkTemplate(null, starter).error.length > 0, true);
  const withStarter = checkTemplate({ ...warm(), starter: { preset: 'artistic', overrides: { plants: [[100, 100, 10]] }, items: [{ type: 'rocket' }, { id: 'b', type: 'bench', x: 300, y: 300 }], look: { name: 'drop' }, templateId: 'x' } }, starter).template;
  assert.deepEqual(withStarter.starter.overrides, { plants: [[100, 100, 10]] });
  assert.deepEqual(withStarter.starter.items.map(i => i.type), ['bench'], 'unknown item types are dropped');
  assert.equal('look' in withStarter.starter || 'templateId' in withStarter.starter, false, 'the look belongs to the template');
});

test('applying a template copies it into the plan (look only, or look and starter)', () => {
  const t = { ...checkTemplate(warm(), starter).template, starter: { preset: 'artistic', overrides: { round: [] }, items: [{ id: 'b', type: 'bench', x: 300, y: 300, w: 120, h: 28, rot: 0 }] } };
  const plan = { preset: 'minimal', overrides: { plants: [[50, 50, 10]] }, items: [{ id: 'w', type: 'wall', x: 1, y: 1 }] };
  const looked = applyTemplate(plan, t, 'look');
  assert.deepEqual(looked.overrides, plan.overrides); assert.deepEqual(looked.items, plan.items);
  assert.equal(looked.preset, 'artistic'); assert.deepEqual(looked.look, t.look); assert.equal(looked.templateId, 'artistic-warm');
  const started = applyTemplate(plan, t, 'starter');
  assert.deepEqual(started.overrides, { round: [] }); assert.deepEqual(started.items.map(i => i.type), ['bench']);
  t.look.floor = '#000000';
  assert.equal(looked.look.floor, '#F3E2C7', 'a copy, not a link');
  const builtIn = createTemplateStore({ fail }).builtIns()[0];
  const plain = applyTemplate({ preset: 'artistic', look: { name: 'x' }, overrides: {} }, builtIn, 'look');
  assert.equal(plain.preset, 'minimal'); assert.equal('look' in plain, false, 'a built-in is the plain template');
  assert.deepEqual(sanitizeLayout(looked).look, looked.look, 'the server keeps the copied look');
});

test('sanitizeLayout keeps an optional templateId; every old layout gives the same output as before', () => {
  assert.equal(sanitizeLayout({ preset: 'minimal', templateId: 'artistic-warm' }).templateId, 'artistic-warm');
  for (const id of ['Bad Id', 'x'.repeat(41), 5]) assert.equal('templateId' in sanitizeLayout({ preset: 'minimal', templateId: id }), false);
  const v2 = sanitizeLayout({ version: 2, plans: [{ id: 'a', name: 'A', floor: 1, layout: { preset: 'minimal', templateId: 'artistic-warm' } }, { id: 'b', name: 'B', floor: 1, layout: { preset: 'artistic' } }] });
  assert.equal(v2.plans[0].layout.templateId, 'artistic-warm');
  const inputs = [null, {}, { preset: 'classic' }, ...Object.keys(LAYOUTS).map(id => ({ preset: id, overrides: arrangementOf(resolveLayout(id)) })), ...Object.values(DESIGNS).map(d => d.layout)];
  for (const input of inputs) {
    const before = sanitizeLayoutV1(input);
    if (before) assert.equal(JSON.stringify(sanitizeLayout(before)), JSON.stringify(before), 'stored layouts are saved byte for byte as before');
  }
  assert.equal(resolveLayout({ preset: 'minimal', templateId: 'artistic-warm' }).templateId, 'artistic-warm', 'the editor keeps templateId');
});

test('KV store: create, read, update, duplicate, delete, index without listing, history of 10, built-ins protected', async () => {
  const kv = fakeKV(); let clock = Date.parse('2026-11-30T00:00:00Z');
  const store = createTemplateStore({ kv, fail, now: () => new Date(clock += 1000).toISOString() });
  assert.deepEqual((await store.list()).templates.map(t => [t.id, t.builtIn]), [['minimal', true], ['artistic', true]]);
  const saved = await store.create(warm());
  assert.equal(saved.updated_at, '2026-11-30T00:00:01.000Z');
  assert.deepEqual(JSON.parse(kv.map.get('templates:index')), [{ id: 'artistic-warm', name: 'Артистик — дулаан', updated_at: saved.updated_at }]);
  const lists = kv.lists; const listed = await store.list();
  assert.equal(kv.lists, lists, 'list() reads the index, not all keys');
  assert.deepEqual(listed.templates.map(t => t.id), ['minimal', 'artistic', 'artistic-warm']); assert.equal(listed.source, 'kv');
  await assert.rejects(store.create(warm()), { status: 409 });
  await assert.rejects(store.create({ ...warm(), id: 'minimal' }), { status: 409 });
  await assert.rejects(store.create({ ...warm(), look: { floor: 'red' } }), { status: 400 });
  for (let i = 0; i < 12; i++) await store.update('artistic-warm', { ...warm(), name: `Дулаан ${i}` });
  assert.equal((await store.get('artistic-warm')).name, 'Дулаан 11');
  assert.equal([...kv.map.keys()].filter(k => k.startsWith('template:artistic-warm:v')).length, 10, 'the last 10 versions are kept');
  await assert.rejects(store.update('minimal', warm()), { status: 403 });
  await assert.rejects(store.remove('artistic'), { status: 403 });
  await assert.rejects(store.update('missing', warm()), { status: 404 });
  const copy = await store.duplicate('minimal');
  assert.deepEqual([copy.id, copy.name, copy.builtIn, copy.base], ['minimal-copy', 'Минимал (хуулбар)', false, 'minimal']);
  assert.equal((await store.duplicate('minimal')).id, 'minimal-copy-2');
  assert.deepEqual(await store.remove('artistic-warm'), { ok: true, id: 'artistic-warm' });
  assert.deepEqual((await store.list()).templates.map(t => t.id), ['minimal', 'artistic', 'minimal-copy', 'minimal-copy-2']);
  assert.ok([...kv.map.keys()].some(k => k.startsWith('template:artistic-warm:v')), 'history stays after delete');
  await assert.rejects(store.get('artistic-warm'), { status: 404 });
});

test('KV failure or a missing binding: the list falls back to the built-ins, writes are refused', async () => {
  const broken = await createTemplateStore({ kv: fakeKV({ broken: true }), fail }).list();
  assert.deepEqual([broken.templates.map(t => t.id), broken.degraded], [['minimal', 'artistic'], true]);
  const none = createTemplateStore({ fail });
  assert.deepEqual((await none.list()), { templates: none.builtIns(), source: 'built-in' });
  await assert.rejects(none.create(warm()), { status: 503 });
  assert.equal((await none.get('artistic')).builtIn, true);
});

test('file store: the same behaviour in a JSON file; seeding writes only the built-in keys', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'livespace-templates-'));
  try {
    const file = join(dir, 'templates.json'), store = createTemplateStore({ file, fail });
    await Promise.all([store.create(warm()), store.create({ ...warm(), id: 'calm', name: 'Нам гүм', base: 'minimal' })]);
    assert.deepEqual((await store.list()).templates.map(t => t.id), ['minimal', 'artistic', 'artistic-warm', 'calm'], 'saved templates by name: «Артистик…» before «Нам гүм»');
    assert.equal((await store.list()).source, 'file');
    const { execFileSync } = await import('node:child_process');
    for (let i = 0; i < 2; i++) execFileSync(process.execPath, ['scripts/seed-templates.mjs', '--file', file], { stdio: 'pipe' });
    const data = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(data['template:minimal'].builtIn, true); assert.equal(data['template:artistic'].name, 'Артистик');
    assert.equal(data['template:artistic-warm'].name, 'Артистик — дулаан', 'admin-made templates are untouched');
    assert.deepEqual(data['templates:index'].map(e => e.id).sort(), ['artistic-warm', 'calm']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Node routes: public list, admin-only writes, 400/403/404/409, and a café keeps its copy after the template is deleted', async () => {
  const server = await startServer();
  try {
    const guest = server.client(), admin = server.client();
    assert.deepEqual((await guest.get('/api/v1/templates')).data.templates.map(t => t.id), ['minimal', 'artistic']);
    assert.equal((await guest.post('/api/v1/admin/templates', warm())).status, 401);
    await admin.post('/api/v1/auth/login', ADMIN);
    let res = await admin.post('/api/v1/admin/templates', warm());
    assert.equal(res.status, 201); assert.equal(res.data.template.id, 'artistic-warm');
    assert.equal((await admin.post('/api/v1/admin/templates', warm())).status, 409);
    assert.equal((await admin.post('/api/v1/admin/templates', { ...warm(), id: 'x y' })).status, 400);
    assert.equal((await admin.put('/api/v1/admin/templates/minimal', warm())).status, 403);
    assert.equal((await admin.del('/api/v1/admin/templates/artistic')).status, 403);
    assert.equal((await admin.put('/api/v1/admin/templates/nope', warm())).status, 404);
    res = await admin.put('/api/v1/admin/templates/artistic-warm', { ...warm(), name: 'Дулаан' });
    assert.equal(res.data.template.name, 'Дулаан');
    assert.equal((await admin.post('/api/v1/admin/templates/artistic/duplicate', {})).data.template.id, 'artistic-copy');
    assert.deepEqual((await guest.get('/api/v1/templates')).data.templates.map(t => t.id), ['minimal', 'artistic', 'artistic-copy', 'artistic-warm']);
    // Apply (copy) to café A, delete the template: the café stays as saved.
    const template = res.data.template, layout = applyTemplate({ preset: 'minimal', overrides: {} }, template, 'look');
    assert.equal((await admin.put('/api/v1/admin/cafes/A/visualization', { status: 'ready', layout })).status, 200);
    assert.equal((await admin.del('/api/v1/admin/templates/artistic-warm')).status, 200);
    const stored = (await admin.get('/api/v1/admin/cafes/A')).data.cafe.visualization.layout;
    assert.deepEqual([stored.templateId, stored.look.floor, stored.preset], ['artistic-warm', '#F3E2C7', 'artistic']);
  } finally { await server.stop(); }
});
