/* ================= floor-plan templates (shared checks) =================
 * A template is a named look (a template recoloured) with optional starting furniture. Templates
 * live in Cloudflare KV (binding TEMPLATES) or, on the local Node server, in a JSON file; the
 * built-in «Минимал» and «Артистик» come from layouts.js and are always available as fallback.
 * Plain data in, plain data out: no DOM, no Node-only API. The Node server, the Cloudflare Worker
 * and the admin editor check templates with this one function.
 *
 *   { id: 'artistic-warm', name: 'Артистик — дулаан', base: 'minimal' | 'artistic',
 *     look: { floorStyle, floor, wall, wood, sofa, plant, accent },   // the editor's look fields
 *     starter: { preset, overrides, items } | null,                    // optional starting furniture
 *     builtIn: false, updated_at }
 *
 * Limits: id [a-z0-9-]{2,40}; name 1–40 characters; colours #RRGGBB; the starter is checked with the
 * layout sanitizer the caller passes in (the server's sanitizeLayout); whole template ≤ 64 KB.
 *
 * Cafés copy a template, they do not link to it: applying one copies its look (and, if chosen, its
 * starter) into the plan's layout with `templateId` for information. Later changes to the template
 * never change a café.
 */
import { jsonBytes, isMultiPlan } from './layout-sanitize.js';

const TEMPLATE_ID = /^[a-z0-9-]{2,40}$/;
const TEMPLATE_LIMITS = Object.freeze({ name: 40, bytes: 64 * 1024 });
const TEMPLATE_BASES = ['minimal', 'artistic'];
const FLOOR_STYLES = ['tiles', 'terrazzo', 'wood'];
const COLOURS = ['floor', 'wall', 'wood', 'sofa', 'plant', 'accent'];
const HEX = /^#[0-9a-f]{6}$/i;

/**
 * Check a template. `checkStarter(layout)` returns a clean one-plan layout or null.
 * Returns { template } or { error } (a Mongolian message for the admin).
 */
function checkTemplate(raw, checkStarter) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Загвар JSON объект байх ёстой.' };
  if (jsonBytes(raw) > TEMPLATE_LIMITS.bytes) return { error: 'Загвар хэт том байна (64 KB-аас ихгүй).' };
  if (typeof raw.id !== 'string' || !TEMPLATE_ID.test(raw.id)) return { error: 'Загварын id нь 2–40 тэмдэгт: a–z, 0–9, «-».' };
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > TEMPLATE_LIMITS.name) return { error: `Загварын нэр 1–${TEMPLATE_LIMITS.name} тэмдэгт байна.` };
  if (!TEMPLATE_BASES.includes(raw.base)) return { error: 'Суурь нь «minimal» эсвэл «artistic» байна.' };
  let look = null;
  if (raw.look != null) {
    if (typeof raw.look !== 'object' || Array.isArray(raw.look)) return { error: 'Өнгөний тохиргоо буруу байна.' };
    if (raw.look.floorStyle != null && !FLOOR_STYLES.includes(raw.look.floorStyle)) return { error: 'Шалны төрөл: tiles, terrazzo эсвэл wood.' };
    for (const key of COLOURS) if (raw.look[key] != null && !(typeof raw.look[key] === 'string' && HEX.test(raw.look[key]))) return { error: `Өнгө #RRGGBB хэлбэртэй байна (${key}).` };
    // The same shape a layout's `look` has, named after the template.
    look = { name, base: raw.base, ...(raw.look.floorStyle ? { floorStyle: raw.look.floorStyle } : {}), ...Object.fromEntries(COLOURS.filter(k => raw.look[k] != null).map(k => [k, raw.look[k].toUpperCase()])) };
  }
  let starter = null;
  if (raw.starter != null) {
    if (typeof raw.starter !== 'object' || Array.isArray(raw.starter) || isMultiPlan(raw.starter)) return { error: 'Эхлэлийн тавилга нэг зураглалын хэлбэртэй байна.' };
    const clean = checkStarter(raw.starter);
    if (!clean) return { error: 'Эхлэлийн тавилга шалгалтад тэнцсэнгүй.' };
    const { look: _look, templateId: _id, ...rest } = clean;
    starter = rest;
  }
  return { template: { id: raw.id, name, base: raw.base, look, starter, builtIn: false } };
}

// What a plan's layout becomes when a template is applied (copy, not link).
// mode 'look': only colours; mode 'starter': colours and the starting furniture.
function applyTemplate(layout, template, mode = 'look') {
  const base = layout && typeof layout === 'object' && !isMultiPlan(layout) ? JSON.parse(JSON.stringify(layout)) : { preset: template.base, overrides: {} };
  const out = mode === 'starter' && template.starter ? { ...base, ...JSON.parse(JSON.stringify(template.starter)) } : base;
  if (mode === 'starter' && template.starter && !template.starter.items) delete out.items;
  out.preset = template.base;
  if (template.look) out.look = JSON.parse(JSON.stringify(template.look)); else delete out.look;
  out.templateId = template.id;
  return out;
}

export { TEMPLATE_ID, TEMPLATE_LIMITS, TEMPLATE_BASES, FLOOR_STYLES, checkTemplate, applyTemplate };
