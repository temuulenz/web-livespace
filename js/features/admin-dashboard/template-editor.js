// Admin: edit one floor-plan template — name, base, floor style and the six colours of the look form,
// plus optional starting furniture arranged on the existing LayoutEditor canvas. The canvas also
// previews the colours. Saved through /api/v1/admin/templates (server/routes/templates.mjs).
import { LayoutEditor, cleanConfig } from './layout-editor.js';
import { lookTheme } from '../../simulation/floor-plan.js';
import { LAYOUTS } from '../../simulation/layouts.js';
import { checkTemplate, applyTemplate, TEMPLATE_BASES, FLOOR_STYLES, TEMPLATE_LIMITS } from '../../simulation/template-sanitize.js';
import { platform } from '../../services/platform.js';
import { Snd } from '../../audio.js';
import { escapeHTML } from '../../../framework/index.js';

const COLOURS = [['floor', 'Шал'], ['wall', 'Хана'], ['wood', 'Ширээ, мод'], ['sofa', 'Буйдан'], ['plant', 'Ургамал'], ['accent', 'Онцлох өнгө']];
const FLOOR_NAMES = { tiles: 'Хавтан', terrazzo: 'Терраццо', wood: 'Модон шал' };

// The colours a template shows: its own look, or its base theme's colours.
export function templateColours(template) {
  const T = lookTheme(template.look || { base: template.base });
  return { floorStyle: template.look?.floorStyle || T.floorStyle, floor: T.floor, wall: T.wall, wood: T.table[1], sofa: T.sofa[0], plant: T.plant[0], accent: T.accents[0] };
}
// A readable id from a name: «Artistic warm» → 'artistic-warm'; other scripts → 'tpl-<time>'.
export function templateId(name) {
  const id = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return id.length >= 2 ? id : `tpl-${Date.now().toString(36)}`;
}
const checkStarter = layout => { try { const clean = cleanConfig(layout); if (!clean.items?.length) delete clean.items; return clean; } catch { return null; } };

export class TemplateEditor {
  constructor(root, { template, isNew = false, onSave = () => { }, onCancel = () => { } }) {
    this.root = root; this.isNew = isNew; this.onSave = onSave; this.onCancel = onCancel; this.events = new AbortController();
    const c = templateColours(template);
    root.innerHTML = `<section class="card tpl-edit" aria-label="Загвар засах">
      <div class="card-h"><h2>${isNew ? 'Шинэ загвар' : `«${escapeHTML(template.name)}» засах`}</h2></div>
      <div class="tpl-form">
        <label>Нэр<input data-tpl="name" maxlength="${TEMPLATE_LIMITS.name}" value="${escapeHTML(template.name)}" placeholder="жишээ нь: Артистик — дулаан" required></label>
        <label>Id<input data-tpl="id" maxlength="40" value="${escapeHTML(template.id)}" ${isNew ? '' : 'readonly'} pattern="[a-z0-9-]{2,40}" placeholder="artistic-warm"></label>
        <label>Суурь<select data-tpl="base">${TEMPLATE_BASES.map(b => `<option value="${b}" ${b === template.base ? 'selected' : ''}>${LAYOUTS[b].name}</option>`).join('')}</select></label>
        <label>Шал<select data-tpl="floorStyle">${FLOOR_STYLES.map(f => `<option value="${f}" ${f === c.floorStyle ? 'selected' : ''}>${FLOOR_NAMES[f]}</option>`).join('')}</select></label>
        ${COLOURS.map(([k, n]) => `<label class="le-color"><input type="color" data-tpl="${k}" value="${c[k]}">${n}</label>`).join('')}
        <label class="le-check"><input type="checkbox" data-tpl="starter" ${template.starter ? 'checked' : ''}> Эхлэлийн тавилгыг загварт хадгалах</label>
      </div>
      <p class="muted tpl-note">Доорх зураглал дээр тавилгыг байрлуулна. Өнгө нь дээрх хэлбэрээс авна. Загвар хэрэглэсэн кафе хуулбараа авдаг тул энэ загварыг хожим өөрчилсөн ч кафе өөрчлөгдөхгүй.</p>
      <p class="auth-msg tpl-msg" data-tpl-msg role="alert" hidden></p>
      <div class="adm-actions"><button type="button" class="btn btn-p" data-tpl-act="save">Хадгалах</button><button type="button" class="btn btn-g" data-tpl-act="cancel">Болих</button></div>
      <div data-tpl-canvas></div></section>`;
    this.editor = new LayoutEditor(root.querySelector('[data-tpl-canvas]'), { layout: applyTemplate(template.starter || { preset: template.base, overrides: {} }, { ...template, look: { name: template.name || 'Шинэ загвар', base: template.base, ...this.look() } }, 'starter'), cafe: { id: `template~${template.id || 'new'}`, name: '' } });
    const on = (type, fn) => root.addEventListener(type, fn, { signal: this.events.signal });
    on('input', e => { if (e.target.closest('[data-tpl]') && e.target.dataset.tpl !== 'name' && e.target.dataset.tpl !== 'id') this.preview(); });
    on('change', e => { if (e.target.dataset.tpl === 'base' || e.target.dataset.tpl === 'floorStyle') this.preview(); });
    on('click', e => { const a = e.target.closest('[data-tpl-act]')?.dataset.tplAct; if (a === 'save') this.save(); else if (a === 'cancel') this.onCancel(); });
  }
  field(k) { return this.root.querySelector(`[data-tpl="${k}"]`); }
  look() {
    if (!this.root.querySelector('[data-tpl]')) return null;
    return { floorStyle: this.field('floorStyle').value, ...Object.fromEntries(COLOURS.map(([k]) => [k, this.field(k).value.toUpperCase()])) };
  }
  value() {
    const name = this.field('name').value.trim(), base = this.field('base').value;
    const starter = this.field('starter').checked ? (({ look, templateId, ...rest }) => rest)(this.editor.getLayout()) : null;
    if (starter) starter.preset = base;
    return { id: this.field('id').value.trim() || templateId(name), name, base, look: this.look(), starter };
  }
  // The canvas shows the new colours on the current furniture.
  preview() { const layout = this.editor.getLayout(), base = this.field('base').value; this.editor.setLayout({ ...layout, preset: base, look: { name: this.field('name').value.trim() || 'Шинэ загвар', base, ...this.look() } }); }
  say(text) { const msg = this.root.querySelector('[data-tpl-msg]'); msg.hidden = !text; msg.textContent = text || ''; }
  async save() {
    const input = this.value(), { error } = checkTemplate(input, checkStarter);
    if (error) { Snd.ui('err'); this.say(error); return; }
    try {
      const { template } = this.isNew ? await platform.api.post('/admin/templates', input) : await platform.api.put(`/admin/templates/${encodeURIComponent(input.id)}`, input);
      Snd.ui('chime'); this.say(''); this.onSave(template);
    } catch (e) { Snd.ui('err'); this.say(e.message || 'Хадгалж чадсангүй.'); }
  }
  destroy() { this.events.abort(); this.editor.destroy(); }
}
