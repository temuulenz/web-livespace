/* ================= several floor plans in one café =================
 * Helpers for the multi-plan layout ({ version: 2, plans: [...] }, see layout-sanitize.js).
 * Pure functions: no DOM, nothing is changed in place, every helper returns new data.
 *
 * `plansOf` always gives an array, so pages can treat every café the same way:
 *   - a multi-plan layout → its plans, sorted by floor, then order;
 *   - a one-plan layout (every café today) → one plan «Үндсэн танхим», 1st floor;
 *   - a café drawn from a design file (designs/index.js) → that design as its one plan.
 * `toLayout` turns plans back into what is saved: one plan → the one-plan format (no
 * `version: 2`), so a café keeps the old format until a second plan is added.
 */
import { PLAN_LIMITS, PLAN_ID, isMultiPlan } from './layout-sanitize.js';
import { designFor, resolveLayout } from './layouts.js';

const MAIN_PLAN = Object.freeze({ id: 'main', name: 'Үндсэн танхим', floor: 1 });
const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
const byFloor = (a, b) => a.floor - b.floor || a.order - b.order;
const renumber = plans => plans.slice().sort(byFloor).map((plan, order) => ({ ...plan, order }));

function plansOf(layout, cafe) {
  if (isMultiPlan(layout) && layout.plans.length) {
    return renumber(layout.plans.map((p, i) => ({ id: p.id, name: p.name, floor: p.floor, order: Number.isInteger(p.order) ? p.order : i, layout: copy(p.layout) })));
  }
  const design = designFor(cafe);
  return [{ ...MAIN_PLAN, order: 0, layout: copy(design ? design.layout : layout ?? null) }];
}

// Halls kept in a café's design file (designs/etugen.js: А заал, Б заал), shown as tabs on the
// public café page and the owner dashboard. Null when the design has fewer than two plans.
function designPlans(cafe) {
  const design = designFor(cafe);
  if (!Array.isArray(design?.plans) || design.plans.length < 2) return null;
  return renumber(design.plans.map((p, i) => ({ id: p.id, name: p.name, floor: p.floor, order: Number.isInteger(p.order) ? p.order : i, layout: copy(p.layout) })));
}

// «1-р давхар · Hall A». Floor 0 is the ground floor, −1 the basement.
function floorLabel(floor) { return floor === 0 ? 'Газрын давхар' : floor < 0 ? 'Хонгил' : `${floor}-р давхар`; }
function planLabel(plan) { return `${floorLabel(plan.floor)} · ${plan.name}`; }

// What is saved: one plan → its own layout (old format); more → { version: 2, plans }.
function toLayout(plans) {
  const list = renumber(plans);
  if (list.length === 1) return copy(list[0].layout);
  return { version: 2, plans: list.map(({ id, name, floor, order, layout }) => ({ id, name, floor, order, layout: copy(layout) })) };
}

// The interior FloorPlan draws for one plan. A plan's own layout wins over a café design file.
function planInterior(plan) { return resolveLayout(plan.layout || { preset: 'minimal' }, null); }

// Replace one plan's layout. For a one-plan layout the id is 'main'.
function withPlan(layout, id, planLayout, cafe) {
  return toLayout(plansOf(layout, cafe).map(plan => plan.id === id ? { ...plan, layout: copy(planLayout) } : plan));
}

const cleanName = name => String(name ?? '').trim().slice(0, PLAN_LIMITS.name);
const validFloor = floor => Number.isInteger(floor) && floor >= PLAN_LIMITS.floorMin && floor <= PLAN_LIMITS.floorMax;

// A readable, unique id from the name: «Hall B» → 'hall-b'; other scripts → 'plan-2'.
function planId(name, taken) {
  const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'plan';
  let id = base, n = 2;
  while (taken.includes(id) || !PLAN_ID.test(id)) id = `${base.slice(0, 20)}-${n++}`;
  return id;
}

function addPlan(plans, { name, floor = 1, layout = null }) {
  if (plans.length >= PLAN_LIMITS.plans) throw new Error(`Хамгийн ихдээ ${PLAN_LIMITS.plans} зураглал нэмнэ.`);
  const clean = cleanName(name); if (!clean) throw new Error('Зураглалын нэр оруулна уу.');
  if (!validFloor(floor)) throw new Error('Давхар −1-ээс 9-ийн хооронд байна.');
  const id = planId(clean, plans.map(p => p.id));
  const order = Math.max(-1, ...plans.filter(p => p.floor === floor).map(p => p.order)) + 1;
  return renumber([...plans, { id, name: clean, floor, order, layout: copy(layout) }]);
}

function removePlan(plans, id) {
  if (plans.length <= 1) throw new Error('Сүүлийн зураглалыг устгах боломжгүй.');
  return renumber(plans.filter(p => p.id !== id));
}

function renamePlan(plans, id, { name, floor } = {}) {
  return renumber(plans.map(plan => {
    if (plan.id !== id) return plan;
    const next = { ...plan };
    if (name !== undefined) { const clean = cleanName(name); if (!clean) throw new Error('Зураглалын нэр оруулна уу.'); next.name = clean; }
    if (floor !== undefined) {
      if (!validFloor(floor)) throw new Error('Давхар −1-ээс 9-ийн хооронд байна.');
      if (floor !== plan.floor) { next.floor = floor; next.order = Math.max(-1, ...plans.filter(p => p.floor === floor).map(p => p.order)) + 1; }
    }
    return next;
  }));
}

// Move a plan one place left (−1) or right (+1) among the plans of its own floor.
// Plans are grouped by floor, so a plan never jumps over another floor.
function movePlan(plans, id, delta) {
  const list = renumber(plans), i = list.findIndex(p => p.id === id), j = i + Math.sign(delta);
  if (i < 0 || j < 0 || j >= list.length || list[j].floor !== list[i].floor) return list;
  [list[i], list[j]] = [list[j], list[i]];
  return list.map((plan, order) => ({ ...plan, order }));
}

export { MAIN_PLAN, plansOf, designPlans,planLabel, floorLabel, toLayout, planInterior, withPlan, addPlan, removePlan, renamePlan, movePlan };
