// Admin café editor: pick a floor-plan template and apply it to the open plan only.
// «Зөвхөн өнгө» copies the look; «Өнгө + эхлэлийн тавилга» also copies the starting furniture.
// A copy, not a link: the plan's layout gets the values and `templateId` for information, so a
// later change to the template never changes the café. Undo (Ctrl+Z) takes the plan back.
// «Энэ зураглалаас загвар үүсгэх» saves the open plan's colours and furniture as a new template.
import { applyTemplate, checkTemplate } from '../../simulation/template-sanitize.js';
import { cleanConfig } from './layout-editor.js';
import { templateId } from './template-editor.js';
import { platform } from '../../services/platform.js';
import { Snd } from '../../audio.js';
import { escapeHTML } from '../../../framework/index.js';

const checkStarter = layout => { try { const clean = cleanConfig(layout); if (!clean.items?.length) delete clean.items; return clean; } catch { return null; } };

export class TemplatePicker {
  // editor(): the open plan's LayoutEditor; label(): the open plan's name for messages.
  constructor(root, { editor, label = () => 'энэ зураглал' }) {
    this.root = root; this.editor = editor; this.label = label; this.templates = []; this.events = new AbortController();
    root.innerHTML = `<div class="lp-row lp-tpl" role="group" aria-label="Загвар хэрэглэх">
        <label>Загвар<select data-tp-select><option value="">Ачаалж байна…</option></select></label>
        <label>Юуг<select data-tp-mode><option value="look">Зөвхөн өнгө</option><option value="starter">Өнгө + эхлэлийн тавилга</option></select></label>
        <button type="button" class="btn btn-o" data-tp-act="apply">Загвар хэрэглэх</button>
        <label>Шинэ загварын нэр<input data-tp-name maxlength="40" placeholder="жишээ нь: Hall B-ийн өнгө"></label>
        <button type="button" class="chip" data-tp-act="create">Энэ зураглалаас загвар үүсгэх</button>
      </div><small class="muted lp-msg" data-tp-msg aria-live="polite"></small>`;
    root.addEventListener('click', e => { const a = e.target.closest('[data-tp-act]')?.dataset.tpAct; if (a === 'apply') this.apply(); else if (a === 'create') this.create(); }, { signal: this.events.signal });
    this.load();
  }
  async load(selected) {
    try { this.templates = (await platform.api.get('/templates')).templates; } catch { this.templates = []; }
    this.fill(selected);
  }
  fill(selected) {
    const select = this.root.querySelector('[data-tp-select]'), current = selected || select.value;
    const list = [...this.templates.filter(t => t.builtIn), ...this.templates.filter(t => !t.builtIn)];
    select.innerHTML = list.map(t => `<option value="${escapeHTML(t.id)}" ${t.id === current ? 'selected' : ''}>${escapeHTML(t.name)}${t.builtIn ? ' (суурь)' : ''}</option>`).join('') || '<option value="">Загвар алга</option>';
  }
  say(text) { this.root.querySelector('[data-tp-msg]').textContent = text; }
  apply() {
    const template = this.templates.find(t => t.id === this.root.querySelector('[data-tp-select]').value); if (!template) return;
    const mode = this.root.querySelector('[data-tp-mode]').value, editor = this.editor();
    editor.snapshot();
    editor.setLayout(applyTemplate(editor.getLayout(), template, mode));
    Snd.ui('whoosh');
    this.say(`«${template.name}» ${mode === 'starter' ? 'өнгө, тавилгатай нь' : 'өнгө'} «${this.label()}»-д хэрэглэгдлээ. «Хадгалах» дарж хадгална; Ctrl+Z буцаана.`);
  }
  async create() {
    const name = this.root.querySelector('[data-tp-name]').value.trim(), layout = this.editor().getLayout();
    const base = ['minimal', 'artistic'].includes(layout.preset) ? layout.preset : 'minimal';
    const { look, templateId: _id, ...starter } = layout;
    const input = { id: templateId(name), name, base, look: look ? Object.fromEntries(['floorStyle', 'floor', 'wall', 'wood', 'sofa', 'plant', 'accent'].filter(k => look[k]).map(k => [k, look[k]])) : null, starter };
    const { error } = checkTemplate(input, checkStarter);
    if (error) { Snd.ui('err'); this.say(error); return; }
    try {
      const { template } = await platform.api.post('/admin/templates', input);
      this.templates = [...this.templates.filter(t => t.id !== template.id), template]; this.fill(template.id);
      Snd.ui('chime'); this.say(`«${template.name}» загвар үүслээ.`); this.root.querySelector('[data-tp-name]').value = '';
    } catch (e) { Snd.ui('err'); this.say(e.message); }
  }
  destroy() { this.events.abort(); }
}
