/* ================= saved floor-plan checks (shared) =================
 * What may be stored in `cafes.visualization.layout`. Plain data in, plain data out: no DOM,
 * no Node-only API. The server (server/services/visualization.mjs, used by Node and by the
 * Cloudflare Worker) and the admin editor import the same rules from here.
 *
 * One plan — the format every café has today, still valid and saved unchanged:
 *   { preset, overrides, look?, items? }
 *
 * Several plans in one café (new):
 *   { version: 2,
 *     plans: [
 *       { id: 'hall-a',   name: 'Hall A',   floor: 1, order: 0, layout: { preset, overrides, look, items } },
 *       { id: 'upstairs', name: 'Upstairs', floor: 2, order: 1, layout: { … } }
 *     ] }
 *   Each plan's `layout` is exactly the one-plan format, so FloorPlan draws it unchanged.
 *   Limits: 1–6 plans; `id` [a-z0-9-]{1,24}, unique; `name` 1–40 characters; `floor` an integer
 *   −1…9; the whole layout at most 256 KB as JSON. Plans are shown sorted by floor, then order.
 *   A café with one plan is saved in the one-plan format, so nothing changes for it.
 */
import { sanitizeItems } from './catalog.js';

const PLAN_LIMITS = Object.freeze({ plans: 6, name: 40, floorMin: -1, floorMax: 9, bytes: 256 * 1024 });
const PLAN_ID = /^[a-z0-9-]{1,24}$/;
const SIDES = ['top', 'bottom', 'left', 'right'];
const LOOK_KEYS = ['name', 'base', 'floorStyle', 'floor', 'wall', 'wood', 'sofa', 'plant', 'accent'];
const COLOUR_KEYS = ['floor', 'wall', 'wood', 'sofa', 'plant', 'accent'];
const finite = (...values) => values.every(Number.isFinite);
const nums = (value, n) => Array.isArray(value) && value.length === n && value.every(v => Number.isFinite(v));
const inWorld = (x, y) => x >= 0 && x <= 800 && y >= 0 && y <= 520;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const angle = a => Math.round(((a % 360) + 540) % 360 - 180);

const isMultiPlan = layout => !!layout && typeof layout === 'object' && layout.version === 2 && Array.isArray(layout.plans);

// A new look (a template recoloured): text fields ≤ 30 characters, colours only as #rrggbb.
// The layout editor uses the same rule for an imported JSON.
function sanitizeLook(look) {
  if (!look || typeof look !== 'object' || typeof look.name !== 'string') return null;
  return Object.fromEntries(LOOK_KEYS.filter(k => typeof look[k] === 'string' && (!COLOUR_KEYS.includes(k) || /^#[0-9a-f]{6}$/i.test(look[k]))).map(k => [k, look[k].slice(0, 30)]));
}

// The room: entrance, windows on any wall, cut-away corners, the optional VIP room.
// `null` means «none» and is kept, as the editor saves it.
function sanitizeRoom(src) {
  const out = {};
  if (src.door === null) out.door = null;
  else if (src.door && SIDES.includes(src.door.side) && finite(src.door.at) && src.door.at >= 0 && src.door.at <= 800) out.door = { side: src.door.side, at: src.door.at };
  if (Array.isArray(src.windows)) out.windows = src.windows.filter(w => (nums(w, 2) && w[0] < w[1]) || (w && SIDES.includes(w.side) && finite(w.a, w.b) && w.a < w.b))
    .filter(w => Array.isArray(w) ? w[0] >= 0 && w[1] <= 800 : w.a >= 0 && w.b <= 800).slice(0, 12).map(w => Array.isArray(w) ? [w[0], w[1]] : { side: w.side, a: w.a, b: w.b });
  if (src.cuts === null) out.cuts = null;
  else if (Array.isArray(src.cuts)) out.cuts = src.cuts.filter(c => nums(c, 4) && inWorld(c[0], c[1]) && c[2] > 0 && c[3] > 0 && inWorld(c[0] + c[2], c[1] + c[3])).slice(0, 4).map(c => [c[0], c[1], c[2], c[3]]);
  if (src.vip === null) out.vip = null;
  else if (src.vip && finite(src.vip.x, src.vip.y, src.vip.w, src.vip.h) && src.vip.w > 0 && src.vip.h > 0 && inWorld(src.vip.x, src.vip.y) && inWorld(src.vip.x + src.vip.w, src.vip.y + src.vip.h)) {
    out.vip = { x: src.vip.x, y: src.vip.y, w: src.vip.w, h: src.vip.h };
    if (typeof src.vip.name === 'string' && src.vip.name.trim()) out.vip.name = src.vip.name.trim().slice(0, 30);
  }
  return out;
}

// A resized or turned order counter (catalog.js counterBox: 100–360 units, −180…180°).
// Only a counter that differs from the original 176×226, unturned, gets these fields.
function sanitizeCounterSize(c) {
  if (!c || !finite(c.w, c.h)) return {};
  const w = Math.round(clamp(c.w, 100, 360)), h = Math.round(clamp(c.h, 100, 360)), rot = Number.isFinite(c.rot) ? angle(c.rot) : 0;
  return w !== 176 || h !== 226 || rot !== 0 ? { w, h, rot } : {};
}

function jsonBytes(value) {
  try { return new TextEncoder().encode(JSON.stringify(value)).length; } catch { return Infinity; }
}

/**
 * Check a multi-plan layout. `onePlan` checks one plan's layout (the server passes its
 * one-plan sanitizer). Anything outside the limits returns null — nothing is guessed.
 */
function sanitizePlans(layout, onePlan) {
  if (!isMultiPlan(layout) || layout.plans.length < 1 || layout.plans.length > PLAN_LIMITS.plans) return null;
  if (jsonBytes(layout) > PLAN_LIMITS.bytes) return null;
  const seen = new Set(), plans = [];
  for (const [i, raw] of layout.plans.entries()) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !PLAN_ID.test(raw.id) || seen.has(raw.id)) return null;
    if (!Number.isInteger(raw.floor) || raw.floor < PLAN_LIMITS.floorMin || raw.floor > PLAN_LIMITS.floorMax) return null;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name || name.length > PLAN_LIMITS.name) return null;
    const inner = raw.layout && typeof raw.layout === 'object' && !Array.isArray(raw.layout) && !isMultiPlan(raw.layout) ? onePlan(raw.layout) : null;
    if (!inner) return null;
    seen.add(raw.id);
    plans.push({ id: raw.id, name, floor: raw.floor, order: Number.isInteger(raw.order) ? raw.order : i, layout: inner });
  }
  plans.sort((a, b) => a.floor - b.floor || a.order - b.order);
  return { version: 2, plans: plans.map((plan, order) => ({ ...plan, order })) };
}

export { PLAN_LIMITS, PLAN_ID, isMultiPlan, sanitizeLook, sanitizeRoom, sanitizeCounterSize, sanitizeItems, sanitizePlans, jsonBytes };
