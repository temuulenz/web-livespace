// Admin: several floor plans for one café («1-р давхар · Hall A | 1-р давхар · Hall B | 2-р давхар · Upstairs | ＋»).
// A plan bar above the existing LayoutEditor. Each plan gets its own LayoutEditor (created when the
// tab is first opened, hidden while another tab is shown), so unsaved changes and undo/redo stay
// per plan. getLayout() / setLayout() / destroy() match LayoutEditor, so the admin page keeps its
// save path: one «Хадгалах» sends every plan in one request.
//
// A café with one plan is edited exactly as before (the stored layout and the café itself go to
// the editor, so design files apply as before) and is saved in the old one-plan format. Only when
// a second plan is added is the layout saved as { version: 2, plans } (js/simulation/layout-sanitize.js).
import { LayoutEditor, cleanConfig } from './layout-editor.js';
import { plansOf, planLabel, floorLabel, toLayout, planInterior, addPlan, removePlan, renamePlan, movePlan } from '../../simulation/plans.js';
import { PLAN_LIMITS, isMultiPlan, sanitizePlans } from '../../simulation/layout-sanitize.js';
import { Snd } from '../../audio.js';
// Floor-plan templates from the template library (KV): applied to the open plan only.
import { TemplatePicker } from './template-picker.js';
import { escapeHTML } from '../../../framework/index.js';

// «Хоосон»: the room, the counter and the entrance only.
const EMPTY = { preset: 'minimal', overrides: { windowBar: null, rug: null, round: [], long: [], sofas: [], chairs: [], plants: [], shelves: [] } };
const STARTS = [['empty', 'Хоосон'], ['minimal', 'Минимал'], ['artistic', 'Артистик'], ['copy', 'Одоогийнхыг хуулах']];
const FLOORS = Array.from({ length: PLAN_LIMITS.floorMax - PLAN_LIMITS.floorMin + 1 }, (_, i) => PLAN_LIMITS.floorMin + i);
const floorOptions = selected => FLOORS.map(f => `<option value="${f}" ${f === selected ? 'selected' : ''}>${floorLabel(f)}</option>`).join('');

export class PlanEditor {
  constructor(root, { layout, cafe }) {
    this.root = root; this.cafe = cafe; this.adding = false; this.events = new AbortController();
    root.innerHTML = `<div class="lp-admin">
      <div class="lp-bar" data-lp-bar></div>
      <details class="lp-json"><summary>Бүх зураглал (JSON)</summary>
        <textarea data-lp-json rows="6" spellcheck="false" aria-label="Бүх зураглалын JSON"></textarea>
        <div class="le-tools"><button type="button" class="chip" data-lp-act="export">JSON гаргах</button><button type="button" class="chip" data-lp-act="import">JSON-оос ачаалах</button></div>
      </details>
      <p class="muted lp-msg" data-lp-msg aria-live="polite"></p>
      <div data-lp-tpl></div>
      <div data-lp-editors></div></div>`;
    this.bar = root.querySelector('[data-lp-bar]'); this.host = root.querySelector('[data-lp-editors]');
    const on = (type, fn) => root.addEventListener(type, fn, { signal: this.events.signal });
    on('click', e => this.click(e));
    on('change', e => this.change(e));
    on('keydown', e => this.key(e));
    this.load(layout || null);
    this.picker = new TemplatePicker(root.querySelector('[data-lp-tpl]'), { editor: () => this.editorFor(this.plan()).editor, label: () => this.plans.length > 1 ? planLabel(this.plan()) : 'энэ зураглал' });
  }

  load(layout) {
    for (const { editor } of this.editors?.values() || []) editor.destroy();
    this.host.replaceChildren(); this.editors = new Map(); this.adding = false;
    this.plans = plansOf(layout, this.cafe);
    // One plan: the editor receives what it received before this feature.
    if (!isMultiPlan(layout)) this.plans[0].layout = layout;
    this.single = !isMultiPlan(layout); this.first = this.plans[0].id;
    this.show(this.plans[0].id);
  }
  plan(id = this.active) { return this.plans.find(p => p.id === id); }
  editorFor(plan) {
    if (this.editors.has(plan.id)) return this.editors.get(plan.id);
    const box = document.createElement('div'); box.dataset.lpEditor = plan.id; this.host.append(box);
    // The first plan belongs to the café (its draft and design file, as before). Other plans get
    // their own draft key and are never replaced by the café's design file.
    const own = plan.id === this.first;
    const cafe = own ? this.cafe : { id: `${this.cafe.id}~${plan.id}`, name: `${this.cafe.name} · ${plan.name}` };
    const entry = { box, editor: new LayoutEditor(box, { layout: own && this.single ? plan.layout : planInterior(plan), cafe }) };
    this.editors.set(plan.id, entry); return entry;
  }
  show(id) {
    this.active = id; const entry = this.editorFor(this.plan(id));
    for (const [pid, e] of this.editors) e.box.hidden = pid !== id;
    entry.box.hidden = false; this.render();
  }
  // Plans with what their editors hold now (unsaved changes included).
  current() { return this.plans.map(p => ({ ...p, layout: this.editors.get(p.id)?.editor.getLayout() ?? p.layout })); }

  /* ---------- the same interface as LayoutEditor ---------- */
  getLayout() { return toLayout(this.current()); }
  setLayout(layout) { if (isMultiPlan(layout)) this.load(layout); else this.editorFor(this.plan()).editor.setLayout(layout); }
  destroy() { this.events.abort(); this.picker?.destroy(); for (const { editor } of this.editors.values()) editor.destroy(); this.editors.clear(); }

  say(text) { this.root.querySelector('[data-lp-msg]').textContent = text; }
  render() {
    const plans = this.plans, active = this.plan(), many = plans.length > 1;
    this.bar.innerHTML = `<div class="lp-head"><span class="le-lab">Зураглалууд</span>
        <div class="lp-tabs" role="tablist" aria-label="Кафены зураглалууд">${plans.map(p => `<button type="button" role="tab" class="lp-tab" data-lp-tab="${escapeHTML(p.id)}" aria-selected="${p.id === this.active}" tabindex="${p.id === this.active ? 0 : -1}">${escapeHTML(many ? planLabel(p) : p.name)}</button>`).join('')}</div>
        <button type="button" class="chip lp-add" data-lp-act="new" aria-expanded="${this.adding}" ${plans.length >= PLAN_LIMITS.plans ? 'disabled' : ''}>＋ Зураглал нэмэх</button></div>
      ${this.adding ? `<div class="lp-row lp-new" role="group" aria-label="Шинэ зураглал">
        <label>Нэр<input data-lp-newname maxlength="${PLAN_LIMITS.name}" placeholder="жишээ нь: Hall B"></label>
        <label>Давхар<select data-lp-newfloor>${floorOptions(active.floor)}</select></label>
        <label>Эхлэх<select data-lp-start>${STARTS.map(([k, n]) => `<option value="${k}">${n}</option>`).join('')}</select></label>
        <button type="button" class="btn btn-p" data-lp-act="create">Нэмэх</button><button type="button" class="btn btn-g" data-lp-act="cancel">Болих</button></div>` : ''}
      ${many ? `<div class="lp-row lp-edit" role="group" aria-label="Сонгосон зураглал">
        <label>Нэр<input data-lp-name maxlength="${PLAN_LIMITS.name}" value="${escapeHTML(active.name)}"></label>
        <label>Давхар<select data-lp-floor>${floorOptions(active.floor)}</select></label>
        <button type="button" class="chip" data-lp-act="left" aria-label="Зүүн тийш зөөх">←</button><button type="button" class="chip" data-lp-act="right" aria-label="Баруун тийш зөөх">→</button>
        <button type="button" class="chip le-del" data-lp-act="delete">Зураглал устгах</button></div>` : ''}
      <small class="muted lp-hint">${many ? '«Хадгалах» бүх зураглалыг нэг дор хадгална.' : 'Нэг зураглалтай кафе өмнөх форматаараа хадгалагдана. Өөр танхим, давхар бол «＋ Зураглал нэмэх».'}</small>`;
  }

  /* ---------- actions ---------- */
  run(fn) { try { fn(); return true; } catch (error) { Snd.ui('err'); this.say(error.message); return false; } }
  click(e) {
    const tab = e.target.closest('[data-lp-tab]');
    if (tab) { if (tab.dataset.lpTab !== this.active) { Snd.ui('click'); this.show(tab.dataset.lpTab); } return; }
    const t = e.target.closest('[data-lp-act]'); if (!t || t.disabled) return;
    const act = t.dataset.lpAct;
    if (act === 'new') { this.adding = !this.adding; this.render(); this.root.querySelector('[data-lp-newname]')?.focus(); }
    else if (act === 'cancel') { this.adding = false; this.render(); }
    else if (act === 'create') this.create();
    else if (act === 'left' || act === 'right') { this.plans = movePlan(this.current(), this.active, act === 'left' ? -1 : 1); this.render(); }
    else if (act === 'delete') this.remove();
    else if (act === 'export') { this.root.querySelector('[data-lp-json]').value = JSON.stringify(this.getLayout(), null, 2); this.say('Бүх зураглалын JSON гарлаа.'); }
    else if (act === 'import') this.importJSON();
  }
  create() {
    const name = this.root.querySelector('[data-lp-newname]').value, floor = +this.root.querySelector('[data-lp-newfloor]').value, start = this.root.querySelector('[data-lp-start]').value;
    const layout = start === 'copy' ? this.editorFor(this.plan()).editor.getLayout() : start === 'empty' ? EMPTY : { preset: start };
    const before = new Set(this.plans.map(p => p.id));
    if (!this.run(() => { this.plans = addPlan(this.current(), { name, floor, layout }); })) return;
    // The first plan of a café that had one plan keeps its name «Үндсэн танхим»; rename it any time.
    this.adding = false; Snd.ui('pop'); this.say('Шинэ зураглал нэмэгдлээ. «Хадгалах» дарж хадгална.');
    this.show(this.plans.find(p => !before.has(p.id)).id);
  }
  remove() {
    const plan = this.plan();
    if (this.plans.length <= 1) { this.say('Сүүлийн зураглалыг устгах боломжгүй.'); return; }
    if (!confirm(`«${planLabel(plan)}» зураглалыг устгах уу? «Хадгалах» дарсны дараа бүр мөсөн устна.`)) return;
    if (!this.run(() => { this.plans = removePlan(this.current(), plan.id); })) return;
    const entry = this.editors.get(plan.id); entry?.editor.destroy(); entry?.box.remove(); this.editors.delete(plan.id);
    Snd.ui('whoosh'); this.say(`«${plan.name}» устгагдлаа.`); this.show(this.plans[0].id);
  }
  change(e) {
    if (e.target.matches('[data-lp-name]')) { this.run(() => { this.plans = renamePlan(this.current(), this.active, { name: e.target.value }); }); this.render(); }
    else if (e.target.matches('[data-lp-floor]')) { this.run(() => { this.plans = renamePlan(this.current(), this.active, { floor: +e.target.value }); }); this.render(); }
  }
  key(e) {
    if (e.key === 'Enter' && e.target.matches('[data-lp-newname]')) { e.preventDefault(); this.create(); return; }
    const tabs = [...this.bar.querySelectorAll('[data-lp-tab]')], i = tabs.indexOf(e.target); if (i < 0) return;
    const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key]; if (j === undefined) return;
    e.preventDefault(); this.show(tabs[(j + tabs.length) % tabs.length].dataset.lpTab); this.bar.querySelector(`[data-lp-tab="${this.active}"]`)?.focus();
  }
  // Import every plan (a { version: 2 } JSON), or one plan's layout into the open tab.
  importJSON() {
    let raw; try { raw = JSON.parse(this.root.querySelector('[data-lp-json]').value); } catch { this.say('JSON буруу байна.'); return; }
    if (isMultiPlan(raw)) {
      const clean = sanitizePlans(raw, layout => { try { return cleanConfig(layout); } catch { return null; } });
      if (!clean) { this.say(`Зураглалын JSON шаардлага хангахгүй: 1–${PLAN_LIMITS.plans} зураглал, давтагдахгүй id, давхар −1…9, нэр ≤ ${PLAN_LIMITS.name} тэмдэгт.`); return; }
      this.load(clean); this.say(`${clean.plans.length} зураглал ачааллаа. «Хадгалах» дарж хадгална.`); return;
    }
    try { this.editorFor(this.plan()).editor.setLayout(cleanConfig(raw)); this.say('Нээлттэй зураглалд ачааллаа.'); } catch (error) { this.say(error.message); }
  }
}
