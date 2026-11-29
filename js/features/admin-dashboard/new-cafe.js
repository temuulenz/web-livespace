// Admin «＋ Шинэ кафе бүртгэх» on the Кафенууд tab: register a café first and hand it to its owner
// now or later. Most cafés still arrive through the partner form (#partner), which stays as it is.
// POST /api/v1/admin/cafes (Node server/routes/admin.mjs, Worker cloudflare/worker.mjs): only the
// name is required; the server checks every field with the same rules as editing a café. The owner
// must be an account with the «Кафе эзэмшигч» role; if the assignment fails the café still exists
// and the owner can be set on the café's page.
import { NEW_CAFE_STATUSES, statusLabel } from '../../live/levels.js';
import { platform } from '../../services/platform.js';
import { Snd } from '../../audio.js';
import { toast } from '../../components/feedback.js';
import { escapeHTML } from '../../../framework/index.js';

const CATEGORIES = ['Кафе', 'Коворкинг', 'Номын сан'];
const DISTRICTS = ['Сүхбаатар', 'Чингэлтэй', 'Баянгол', 'Хан-Уул', 'Баянзүрх', 'Сонгинохайрхан'];
const options = (list, selected) => list.map(([value, label]) => `<option value="${escapeHTML(value)}" ${value === selected ? 'selected' : ''}>${escapeHTML(label)}</option>`).join('');

export class NewCafeForm {
  constructor(root, { onCreated = () => { } } = {}) {
    this.root = root; this.onCreated = onCreated; this.busy = false; this.events = new AbortController();
    root.innerHTML = `<details class="card adm-new">
      <summary class="btn btn-p">＋ Шинэ кафе бүртгэх</summary>
      <form class="form adm-form" data-new-cafe novalidate>
        <p class="muted full">Ихэнх кафе «Хамтран ажиллах» маягтаар өөрөө бүртгүүлдэг. Энд LiveSpace баг кафег урьдчилан бүртгэнэ. Зөвхөн нэр заавал; эзэмшигчийг одоо эсвэл дараа нь кафены хуудаснаас онооно.</p>
        <div class="fld"><label>Кафены нэр *</label><input name="name" maxlength="80" required></div>
        <div class="fld"><label>Ангилал</label><select name="category">${options(CATEGORIES.map(c => [c, c]), 'Кафе')}</select></div>
        <div class="fld"><label>Дүүрэг</label><select name="district"><option value="">—</option>${options(DISTRICTS.map(d => [d, d]))}</select></div>
        <div class="fld"><label>Ажлын цаг</label><div class="pf-hours"><input name="open" type="time" aria-label="Нээх цаг"><span>–</span><input name="close" type="time" aria-label="Хаах цаг"></div></div>
        <div class="fld full"><label>Хаяг</label><input name="address" maxlength="200"></div>
        <div class="fld"><label>Холбоо барих хүн</label><input name="contact_name" maxlength="80"></div>
        <div class="fld"><label>Утас</label><input name="phone" type="tel" inputmode="tel" maxlength="30"></div>
        <div class="fld"><label>И-мэйл</label><input name="email" type="email" maxlength="200"></div>
        <div class="fld"><label>Суудлын тоо</label><input name="total_seats" type="number" min="1" max="2000" step="1"></div>
        <div class="fld"><label>Өгөгдөл</label><select name="data_mode">${options([['live', 'Бодит (мэдрэгч)'], ['demo', 'Демо']], 'live')}</select></div>
        <div class="fld"><label>Эхлэх шат</label><select name="status">${options(NEW_CAFE_STATUSES.map(s => [s, statusLabel(s)]), 'contacting')}</select></div>
        <div class="fld full"><label>Тайлбар</label><textarea name="description" rows="2" maxlength="1000"></textarea></div>
        <div class="fld full"><label>Эзэмшигчийн и-мэйл <small class="muted">— заавал биш; «Кафе эзэмшигч» эрхтэй бүртгэл</small></label><input name="owner_email" type="email" maxlength="200" autocomplete="off" list="adm-new-owner-list" placeholder="owner@example.com"><datalist id="adm-new-owner-list"></datalist></div>
        <p class="auth-msg full" data-new-msg role="alert" hidden></p>
        <div class="fld full"><button class="btn btn-p" data-new-submit>Кафе бүртгэх</button></div>
      </form></details>`;
    this.form = root.querySelector('[data-new-cafe]');
    this.form.addEventListener('submit', e => { e.preventDefault(); this.submit(); }, { signal: this.events.signal });
    root.querySelector('details').addEventListener('toggle', e => { if (e.target.open) this.loadOwners(); }, { signal: this.events.signal });
  }
  async loadOwners() {
    if (this.owners) return;
    try { this.owners = (await platform.api.get('/admin/users?role=owner')).users || []; } catch { this.owners = []; }
    this.root.querySelector('#adm-new-owner-list').innerHTML = this.owners.map(u => `<option value="${escapeHTML(u.email)}">${escapeHTML(u.name || '')}</option>`).join('');
  }
  say(text) { const msg = this.root.querySelector('[data-new-msg]'); msg.hidden = !text; msg.textContent = text || ''; }
  // Only filled fields are sent; the server applies its own checks again.
  body() {
    const f = this.form.elements, value = name => f[name].value.trim(), out = { name: value('name'), category: f.category.value, data_mode: f.data_mode.value, status: f.status.value };
    for (const key of ['district', 'address', 'contact_name', 'phone', 'email', 'description']) if (value(key)) out[key] = value(key);
    if (value('open') && value('close')) out.hours = `${value('open')}–${value('close')}`;
    if (value('total_seats')) out.total_seats = Number(value('total_seats'));
    if (value('owner_email')) out.owner_email = value('owner_email');
    return out;
  }
  async submit() {
    if (this.busy) return;
    const body = this.body();
    if (!body.name) { Snd.ui('err'); this.say('Кафены нэр оруулна уу.'); this.form.elements.name.focus(); return; }
    if (!!this.form.elements.open.value !== !!this.form.elements.close.value || (body.hours && this.form.elements.open.value === this.form.elements.close.value)) { Snd.ui('err'); this.say('Нээх, хаах цагийг хоёуланг нь оруулна уу.'); return; }
    if (body.total_seats != null && !(Number.isInteger(body.total_seats) && body.total_seats >= 1 && body.total_seats <= 2000)) { Snd.ui('err'); this.say('Суудлын тоо 1–2000 бүхэл тоо байна.'); return; }
    const button = this.form.querySelector('[data-new-submit]');
    this.busy = true; button.disabled = true; button.textContent = 'Бүртгэж байна…'; this.say('');
    try {
      const result = await platform.api.post('/admin/cafes', body);
      Snd.ui('chime');
      toast(result.owner_error ? `«${result.cafe.name}» бүртгэгдлээ, гэхдээ эзэмшигч оноогдсонгүй: ${result.owner_error}` : result.owner ? `«${result.cafe.name}» бүртгэгдэж, ${result.owner.email}-д оноогдлоо` : `«${result.cafe.name}» бүртгэгдлээ. Эзэмшигчийг дараа нь оноож болно.`, !result.owner_error);
      this.form.reset(); this.root.querySelector('details').open = false;
      this.onCreated(result.cafe);
    } catch (error) {
      Snd.ui('err');
      const details = error.details ? ' ' + Object.entries(error.details).map(([k, v]) => `${k}: ${v}`).join(', ') : '';
      this.say((error.message || 'Бүртгэж чадсангүй.') + details);
    } finally { this.busy = false; button.disabled = false; button.textContent = 'Кафе бүртгэх'; }
  }
  destroy() { this.events.abort(); }
}
