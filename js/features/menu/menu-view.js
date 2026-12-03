// Public café menu: photo, name, ₮ price, grouped by category. Items marked
// «өнөөдөр байхгүй» stay visible but greyed with a «Дууссан» label.
import { Component, html, raw } from '../../../framework/index.js';
import { I } from '../../icons.js';
import { Snd } from '../../audio.js';
import { customer } from '../../services/customer-adapter.js';
import { formatMNT, groupMenu, MENU_CATEGORIES } from '../../services/customer-rules.js';

// Items without a photo get an example product photograph of their kind (royalty-free, see
// docs/PHOTO_CREDITS.md), labelled «Жишээ» so it is never taken for the café's own photo.
// Owner categories are free text, so the kind is guessed from the category or product name.
const PHOTOS = new URL('./photos/', import.meta.url).href;
const KINDS = [
  ['tea', /цай|tea|matcha|матча/i],
  ['drink', /ундаа|жүүс|juice|smoothie|смүүти|лимонад|lemonade|хүйтэн|iced|cold|frappe|фраппе|сүүн коктейль|shake/i],
  ['pastry', /талх|круассан|croissant|bakery|пекар|боов|bun|bagel|маффин|muffin/i],
  ['dessert', /амттан|бялуу|торт|cake|чизкейк|cheesecake|брауни|brownie|макарон|тарт|tart|dessert|мөхөөлдөс|ice ?cream|pudding|пудинг/i],
  ['food', /хоол|food|сэндвич|sandwich|бургер|burger|салат|salad|паста|pasta|пицца|pizza|шөл|soup|өглөөний цай|breakfast|tost|тост/i],
  ['coffee', /кофе|coffee|латте|latte|капучино|cappuccino|американо|americano|эспрессо|espresso|мокка|mocha|раф/i]
];
export const menuPlaceholder = (...names) => {
  const text = names.filter(Boolean).join(' ');
  return PHOTOS + (KINDS.find(([, test]) => test.test(text))?.[0] || 'coffee') + '.webp';
};
export const menuPhoto = item => item.photo || menuPlaceholder(item.category, item.name);

export const menuItemHTML = item => html`<article class="menu-item${item.available ? '' : ' is-out'}" data-key="mi-${item.id}" ${raw(item.photo ? '' : 'data-example')}>
  <img src="${menuPhoto(item)}" alt="" loading="lazy" decoding="async" width="116" height="88">
  <div class="menu-txt"><b>${item.name}</b><span class="menu-price num">${formatMNT(item.price)}</span></div>
  ${item.available ? '' : html`<span class="menu-out">Дууссан</span>`}
</article>`;

export class MenuSection extends Component {
  initialState() { return { items: null, error: '', cat: 'all' }; }
  events() {
    return { 'click [data-demo-menu-expand]': () => this.setState({ expanded: !this.state.expanded }), 'click [data-menu-cat]': (e, b) => { Snd.ui('click'); this.setState({ cat: b.dataset.menuCat }); } };
  }
  onMount() { this.onCleanup(customer.subscribe(() => this.load())); this.load(); }
  async load() {
    try { this.setState({ items: await customer.menu.list(this.props.cafeId), error: '' }); }
    catch (error) { this.setState({ error: error.message || 'Цэс ачаалж чадсангүй' }); }
  }
  render() {
    const { items, error, cat } = this.state;
    const head = html`<div class="card-h"><h2>${raw(I.cup)} Меню</h2>${this.props.detail && items?.length ? html`<button class="btn btn-o" data-demo-menu-expand aria-expanded="${!!this.state.expanded}" aria-controls="cdDemoMenu">${this.state.expanded ? 'Товч цэс' : 'Бүх меню'} ${raw(I.arr)}</button>` : ''}${this.props.demo || customer.mode === 'mock' ? html`<span class="badge b-demo">ДЕМО</span>` : ''}</div>`;
    if (error) return html`${head}<p class="muted">${error}</p>`;
    if (!items) return html`${head}<div class="skel" style="height:140px"></div>`;
    if (!items.length) return html`${head}<p class="muted">Энэ кафе цэсээ хараахан оруулаагүй байна.</p>`;
    const groups = groupMenu(items), cats = groups.map(([c]) => c);
    const shown = cat === 'all' || !cats.includes(cat) ? groups : groups.filter(([c]) => c === cat);
    const out = items.filter(item => !item.available).length;
    return html`<div class="${this.props.detail ? 'cd-menu' : ''}">${head}
      ${!this.props.detail ? html`<p class="muted menu-note">Үнэ төгрөгөөр${out ? html` · <span class="menu-out-k">Дууссан</span> — өнөөдөр байхгүй` : ''} · Төлбөрийг кафе дээр төлнө.</p>` : ''}
      ${cats.length > 1 ? html`<div class="chips menu-cats" role="group" aria-label="Цэсийн ангилал">
        <button class="chip" data-menu-cat="all" aria-pressed="${cat === 'all' || !cats.includes(cat)}">Бүгд</button>
        ${MENU_CATEGORIES.filter(c => cats.includes(c)).map(c => html`<button class="chip" data-menu-cat="${c}" aria-pressed="${c === cat}">${c}</button>`)}</div>` : ''}
      <div id="cdDemoMenu">${this.props.detail && !this.state.expanded
        ? html`<div class="menu-grid cd-menu-row">${shown.flatMap(([, list]) => list).slice(0, 5).map(menuItemHTML)}</div>`
        : shown.map(([category, list]) => html`<section class="menu-group" data-key="mg-${category}"><h3>${category}</h3><div class="menu-grid">${list.map(menuItemHTML)}</div></section>`)}</div></div>`;
  }
}
