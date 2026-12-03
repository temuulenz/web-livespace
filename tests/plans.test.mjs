// Several floor plans per café — frontend part: js/simulation/plans.js and the first-plan
// fallback of resolveLayout.
import assert from 'node:assert/strict';
import test from 'node:test';
import { sanitizeLayout } from '../server/services/visualization.mjs';
import { isMultiPlan } from '../js/simulation/layout-sanitize.js';
import { DESIGNS, resolveLayout } from '../js/simulation/layouts.js';
import * as P from '../js/simulation/plans.js';

const v2 = () => ({
  version: 2,
  plans: [
    { id: 'upstairs', name: 'Upstairs', floor: 2, order: 0, layout: { preset: 'artistic', overrides: { door: { side: 'left', at: 120 } }, items: [{ id: 'st', type: 'stairs', x: 110, y: 120 }] } },
    { id: 'hall-b', name: 'Hall B', floor: 1, order: 1, layout: { preset: 'minimal', overrides: {}, items: [{ id: 'w1', type: 'wall', x: 400, y: 260, w: 12, h: 300, rot: 0 }] } },
    { id: 'hall-a', name: ' Hall A ', floor: 1, order: 0, layout: { preset: 'minimal', overrides: { plants: [[100, 100, 10]] }, look: { name: 'A', floor: '#EEE9E0' } } }
  ]
});

test('plans.js: one plan, design files, labels and the saved shape', () => {
  assert.deepEqual(P.plansOf({ preset: 'artistic' }, { id: 'A', name: 'Номт' }), [{ id: 'main', name: 'Үндсэн танхим', floor: 1, order: 0, layout: { preset: 'artistic' } }]);
  assert.deepEqual(P.plansOf(null, { id: 'A', name: 'Номт' })[0].layout, null);
  assert.deepEqual(P.plansOf(null, { id: 'K', name: 'Sunny Day Coffee Shop' })[0].layout, DESIGNS['sunny-day'].layout, 'a design file is the one plan');
  const plans = P.plansOf(sanitizeLayout(v2()), { id: 'X', name: 'X' });
  assert.deepEqual(plans.map(P.planLabel), ['1-р давхар · Hall A', '1-р давхар · Hall B', '2-р давхар · Upstairs']);
  assert.equal(P.floorLabel(0), 'Газрын давхар'); assert.equal(P.floorLabel(-1), 'Хонгил');
  assert.equal(P.toLayout(plans).version, 2);
  assert.deepEqual(P.toLayout([plans[1]]), plans[1].layout, 'one plan is saved in the old format');
  const replaced = P.withPlan(sanitizeLayout(v2()), 'hall-b', { preset: 'artistic' });
  assert.deepEqual(replaced.plans.find(p => p.id === 'hall-b').layout, { preset: 'artistic' });
  assert.deepEqual(P.withPlan({ preset: 'minimal' }, 'main', { preset: 'artistic' }), { preset: 'artistic' });
  assert.equal(P.planInterior(plans[2]).items[0].type, 'stairs');
  assert.ok(isMultiPlan(P.toLayout(plans)));
});

test('plans.js: add, rename, move and remove', () => {
  let plans = P.plansOf({ preset: 'minimal' }, { id: 'A' });
  plans = P.addPlan(plans, { name: 'Hall B', floor: 1, layout: { preset: 'artistic' } });
  plans = P.addPlan(plans, { name: 'Дээд давхар', floor: 2 });
  plans = P.addPlan(plans, { name: 'Hall B', floor: 1 });
  assert.deepEqual(plans.map(p => [p.id, p.floor, p.order]), [['main', 1, 0], ['hall-b', 1, 1], ['hall-b-2', 1, 2], ['plan', 2, 3]]);
  assert.throws(() => P.addPlan(plans, { name: ' ', floor: 1 }), /нэр/);
  assert.throws(() => P.addPlan(plans, { name: 'X', floor: 10 }), /Давхар/);
  let full = plans; for (const name of ['E', 'F']) full = P.addPlan(full, { name, floor: 3 });
  assert.throws(() => P.addPlan(full, { name: 'G', floor: 3 }), /6/);
  assert.deepEqual(P.movePlan(plans, 'hall-b', -1).map(p => p.id), ['hall-b', 'main', 'hall-b-2', 'plan']);
  assert.deepEqual(P.movePlan(plans, 'hall-b-2', 1).map(p => p.id), ['main', 'hall-b', 'hall-b-2', 'plan'], 'never jumps to another floor');
  const renamed = P.renamePlan(plans, 'plan', { name: 'Upstairs', floor: 0 });
  assert.deepEqual(renamed.map(p => [p.id, p.name, p.floor]), [['plan', 'Upstairs', 0], ['main', 'Үндсэн танхим', 1], ['hall-b', 'Hall B', 1], ['hall-b-2', 'Hall B', 1]]);
  assert.throws(() => P.renamePlan(plans, 'main', { name: '' }), /нэр/);
  let left = P.removePlan(plans, 'hall-b'); left = P.removePlan(left, 'hall-b-2'); left = P.removePlan(left, 'plan');
  assert.deepEqual(left.map(p => p.id), ['main']);
  assert.throws(() => P.removePlan(left, 'main'), /Сүүлийн/);
  assert.deepEqual(P.toLayout(left), { preset: 'minimal' }, 'back to one plan → the old format');
  assert.equal(plans.length, 4, 'helpers never change their input');
});

test('a page without plan tabs draws the first plan of a multi-plan layout', () => {
  const saved = sanitizeLayout(v2());
  const first = resolveLayout(null, { id: 'X', name: 'X', visualization: { layout: saved } });
  assert.deepEqual(first.plants, [[100, 100, 10]]);
  assert.equal(first.look.name, 'A');
});


test('plans.js: a design file with several halls (Etugen: А заал, Б заал) gives tabs, each hall drawn from its own layout', () => {
  const etugen = { id: 'E', name: 'Etugen Hub & Coffee' };
  const plans = P.designPlans(etugen);
  assert.deepEqual(plans.map(P.planLabel), ['1-р давхар · А заал', '1-р давхар · Б заал']);
  assert.deepEqual(DESIGNS.etugen.layout, DESIGNS.etugen.plans[0].layout, 'without tabs the first hall is drawn');
  assert.equal(resolveLayout(null, etugen).items.some(i => i.text === 'А заал'), true);
  const labels = plans.map(p => P.planInterior(p).items.find(i => i.type === 'label' && /заал/.test(i.text))?.text);
  assert.deepEqual(labels, ['А заал', 'Б заал']);
  assert.equal(P.designPlans({ id: 'K', name: 'Sunny Day Coffee Shop' }), null, 'a one-layout design gets no tabs');
  assert.equal(P.designPlans({ id: 'E2', name: 'Etugen Student Hub' }).length, 2, 'the café name used on the live site matches too');
  assert.equal(P.designPlans({ id: 'A', name: 'Номт' }), null);
});
