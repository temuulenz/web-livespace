// Admin «Загварын сан»: every floor-plan template as a card with a small live preview (the same
// FloorPlan engine, editor mode: drawn once, no animation loop), its name and a built-in badge.
// Засах / Хуулах / Устгах, and «＋ Шинэ загвар» from Минимал or Артистик. Built-ins can only be copied.
// Templates come from GET /api/v1/templates; after a write the saved template is used at once,
// because KV may need up to a minute to show it everywhere.
import { FloorPlan } from '../../simulation/floor-plan.js';
import { LAYOUTS } from '../../simulation/layouts.js';
import { applyTemplate, TEMPLATE_BASES } from '../../simulation/template-sanitize.js';
import { TemplateEditor, templateColours } from './template-editor.js';
import { platform } from '../../services/platform.js';
import { Snd } from '../../audio.js';
import { toast } from '../../components/feedback.js';
import { escapeHTML } from '../../../framework/index.js';

export class TemplateLibrary {
  constructor(root) {
    this.root = root; this.templates = []; this.previews = []; this.editor = null; this.events = new AbortController();
    root.innerHTML = `<section class="card tpl-lib" aria-label="Загварын сан">
      <div class="card-h"><h2>Загварын сан</h2>
        <div class="tpl-new"><label class="muted">Суурь<select data-tpl-newbase>${TEMPLATE_BASES.map(b => `<option value="${b}">${LAYOUTS[b].name}</option>`).join('')}</select></label>
        <button type="button" class="btn btn-p" data-tpl-act="new">＋ Шинэ загвар</button></div></div>
      <p class="muted">Загварыг кафе бүрийн зураглалын засагчаас «Загвар хэрэглэх»-ээр хэрэглэнэ. Кафе загварын хуулбарыг авдаг тул энд өөрчилсөн, устгасан ч одоо байгаа кафе өөрчлөгдөхгүй.</p>
      <p class="muted tpl-source" data-tpl-source aria-live="polite"></p>
      <div class="tpl-grid" data-tpl-grid><p class="muted">Ачаалж байна…</p></div></section>
      <div data-tpl-editor></div>`;
    root.addEventListener('click', e => this.click(e), { signal: this.events.signal });
    this.load();
  }
  async load() {
    try { const { templates, source, degraded } = await platform.api.get('/templates'); this.templates = templates; this.source(source, degraded); }
    catch { this.templates = []; this.source('error'); }
    this.render();
  }
  source(source, degraded) {
    this.root.querySelector('[data-tpl-source]').textContent = degraded || source === 'error' ? 'Загварын сантай холбогдож чадсангүй — зөвхөн суурь загварууд харагдаж байна.' : source === 'built-in' ? 'Загварын сан (KV) энэ орчинд холбогдоогүй — зөвхөн суурь загварууд.' : '';
  }
  // Keep a saved template in the list right away (KV is eventually consistent).
  upsert(template) { this.templates = [...this.templates.filter(t => t.id !== template.id), template]; this.render(); }
  sorted() { return [...this.templates.filter(t => t.builtIn), ...this.templates.filter(t => !t.builtIn).sort((a, b) => a.name.localeCompare(b.name, 'mn'))]; }
  render() {
    for (const fp of this.previews) fp.destroy(); this.previews = [];
    const grid = this.root.querySelector('[data-tpl-grid]');
    grid.innerHTML = this.sorted().map(t => `<article class="tpl-card" data-tpl-id="${escapeHTML(t.id)}">
        <div class="plan-wrap tpl-preview" data-tpl-preview aria-hidden="true"></div>
        <div class="tpl-meta"><b>${escapeHTML(t.name)}</b>${t.builtIn ? ' <span class="badge b-typ">СУУРЬ</span>' : ''}<small class="muted">${escapeHTML(LAYOUTS[t.base]?.name || t.base)} дээр · ${t.starter && !t.builtIn ? 'эхлэлийн тавилгатай' : 'өнгө'}</small>
          <span class="tpl-swatch">${Object.entries(templateColours(t)).filter(([k]) => k !== 'floorStyle').map(([, c]) => `<i style="background:${c}"></i>`).join('')}</span></div>
        <div class="tpl-actions">${t.builtIn ? '' : `<button type="button" class="chip" data-tpl-act="edit">Засах</button>`}<button type="button" class="chip" data-tpl-act="copy">Хуулах</button>${t.builtIn ? '' : `<button type="button" class="chip le-del" data-tpl-act="delete">Устгах</button>`}</div>
      </article>`).join('') || '<p class="muted">Загвар алга.</p>';
    for (const card of grid.querySelectorAll('[data-tpl-id]')) {
      const t = this.templates.find(x => x.id === card.dataset.tplId);
      this.previews.push(new FloorPlan(card.querySelector('[data-tpl-preview]'), { id: `template-${t.id}`, name: t.name, occ: 0 }, { layout: applyTemplate({ preset: t.base, overrides: {} }, t, 'starter'), editor: true }));
    }
  }
  open(template, isNew) {
    this.editor?.destroy();
    const host = this.root.querySelector('[data-tpl-editor]');
    this.editor = new TemplateEditor(host, { template, isNew, onSave: saved => { this.close(); this.upsert(saved); toast(`«${saved.name}» хадгалагдлаа`, true); }, onCancel: () => this.close() });
    host.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  close() { this.editor?.destroy(); this.editor = null; this.root.querySelector('[data-tpl-editor]').innerHTML = ''; }
  async click(e) {
    const t = e.target.closest('[data-tpl-act]'); if (!t || t.closest('[data-tpl-editor]')) return;
    const act = t.dataset.tplAct, id = t.closest('[data-tpl-id]')?.dataset.tplId, template = this.templates.find(x => x.id === id);
    if (act === 'new') { const base = this.root.querySelector('[data-tpl-newbase]').value; Snd.ui('pop'); this.open({ id: '', name: '', base, look: null, starter: null }, true); }
    else if (act === 'edit') this.open(template, false);
    else if (act === 'copy') {
      try { const { template: copy } = await platform.api.post(`/admin/templates/${encodeURIComponent(id)}/duplicate`, {}); Snd.ui('pop'); this.upsert(copy); this.open(copy, false); }
      catch (error) { Snd.ui('err'); toast(error.message); }
    } else if (act === 'delete') {
      if (!confirm(`«${template.name}» загварыг устгах уу? Үүнийг хэрэглэсэн кафе өөрчлөгдөхгүй.`)) return;
      try { await platform.api.del(`/admin/templates/${encodeURIComponent(id)}`); Snd.ui('whoosh'); this.templates = this.templates.filter(x => x.id !== id); this.render(); }
      catch (error) { Snd.ui('err'); toast(error.message); }
    }
  }
  destroy() { this.events.abort(); this.editor?.destroy(); for (const fp of this.previews) fp.destroy(); }
}
