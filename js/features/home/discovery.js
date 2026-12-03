import { escapeHTML, mount } from '../../../framework/index.js';
import { $, $$ } from '../../dom.js';
import { I } from '../../icons.js';
import { Prefs, F, favs } from '../../state.js';
import { createTour } from './tour.js';
import { nearbyHTML, mountNearby, distanceMetres } from './nearby.js';
import { platform, loadCatalogue } from '../../services/platform.js';
import { categories, recommendationEntries, publishedMenuGroups, activePromotion, ratingText, isDemoCafe } from './recommendations.js';
import { SS } from '../../cafes.js';
import { trustState, wifiState } from '../../live/status.js';
import { cafeLngLat } from '../../map-gl.js';
import { toast } from '../../components/feedback.js';
// The owner's cover (or first gallery) photo; the example photograph otherwise.
import { cafeImage, loadCafeImages } from '../../services/cafe-images.js';

const exampleArt = {
  near: ['cafe-dessert.webp', 'cafe-cartoon.webp', 'cafe-dessert-card.webp'],
  dessert: ['cafe-bakery-desktop.webp', 'cafe-pastry-cartoon.webp'],
  work: ['cafe-work-desktop.webp', 'cafe-cartoon.webp'],
  promo: ['cafe-dessert.webp', 'cafe-pastry-cartoon.webp', 'cafe-dessert-card.webp'],
  coffee: ['cafe-interior-desktop.webp', 'cafe-cartoon.webp'],
  seats: ['cafe-work-desktop.webp', 'cafe-pastry-cartoon.webp']
};
const cardArt = [exampleArt.coffee, exampleArt.dessert, exampleArt.work, exampleArt.near];
const asset = filename => new URL(filename, import.meta.url).href;
const cafeLink = c => '#cafe-' + encodeURIComponent(c.id);
const expand = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 5h5v5m0-5-5 5M5 14v5h5m-5 0 5-5"/></svg>';
function art(category, featured = false, index = 0) {
  const offset = categories.indexOf(category);
  const [desktop, mobile, desktopSmall = desktop] = featured
    ? exampleArt[category.key] : cardArt[(offset + index) % cardArt.length];
  const mobileSource = !featured && mobile === 'cafe-cartoon.webp' ? 'cafe-cartoon-small.webp' : mobile;
  return `<picture>
    <source media="(min-width: 821px)" srcset="${asset(featured ? desktop : desktopSmall)}">
    <img src="${asset(mobileSource)}" alt="" width="1200" height="800"
      ${featured ? 'fetchpriority="high"' : 'loading="lazy"'} decoding="async">
  </picture>`;
}
const artworkLabel = `<span class="dis-art-label"><span class="dis-label-mobile">Кафены зураглал</span><span class="dis-label-desktop">Жишээ зураг</span></span>`;
const settings = filterCount => `
  <button class="dis-setting" type="button" data-dis-map aria-label="Газрын зураг руу очих">${I.map}</button>
  <button class="dis-setting dis-filter" type="button" data-dis-filter aria-label="Нарийвчилсан шүүлтүүр" aria-haspopup="dialog">${I.filter}<span class="dis-filter-count">${filterCount || ''}</span></button>`;
const demoDescriptions = {
  promo: 'Хямдрал, багцын жишээг үзээрэй.',
  seats: 'Сул суудлын жишээ мэдээллийг үзээрэй.'
};
// The four purposes under the search: the same filter as the café list and the map (F.purpose).
const PURPOSES = [['Сурах', I.book], ['Ажиллах', I.laptop], ['Найзуудтай', I.people], ['Тухтай', I.sofa]];
const heart = c => `<button type="button" class="heart dis-heart" data-fav="${escapeHTML(c.id)}" aria-pressed="${favs.has(c.id)}" aria-label="${escapeHTML(c.name)} хадгалах">${I.heart}</button>`;

/* ---------- Онцлох кафе: картын овоо (card stack) ----------
   Stories: the front card shows one café at a time. Autoplay, the arrows and swipes go through up to
   STORY cafés of the current category, then on to the next category, like stories; a café that is
   already on screen is not shown twice in a row. The next two cafés lie behind it (photos only). Live values come only from the café record: anything unknown
   is hidden, demo values keep their «ДЕМО» label. */
const LEVELS = { free: 'Сул', mid: 'Дунд', full: 'Дүүрэн' };
const KIND_LABEL = { live: 'ШУУД', test: 'ТУРШИЛТ', demo: 'ДЕМО' };
const STORY = 5;
const distanceText = m => m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} м` : `${(m / 1000).toFixed(1)} км`;
// A real café photo: the owner's cover or gallery photo (services/cafe-images.js) or one in the record
// (https:// or this site's /…); otherwise the category's example photograph, labelled «Жишээ зураг».
const photoUrl = cafe => {
  const photo = Array.isArray(cafe?.photos) ? cafe.photos[0] : null;
  const url = (typeof photo === 'string' ? photo : photo?.url) || (cafe ? cafeImage(cafe.id) : null);
  return typeof url === 'string' && /^(https:\/\/|\/(?!\/))/.test(url) ? url : '';
};
// data-dis-photo: if the real photo fails to load, the example photograph takes its place.
const photoHTML = (cafe, category) => photoUrl(cafe)
  ? `<img src="${escapeHTML(photoUrl(cafe))}" alt="" width="1200" height="800" decoding="async" data-dis-photo="${category.key}">` : art(category, true);
function liveOf(cafe, staleAfterSec) {
  const trust = trustState(cafe, { staleAfterSec });
  const fresh = Boolean(cafe.open) && trust.kind in KIND_LABEL;
  const free = !fresh ? null : trust.kind === 'demo' ? (Number.isFinite(cafe.occ) ? 100 - cafe.occ : null) : cafe.live?.free_pct;
  const occ = Number.isFinite(free) && free >= 0 && free <= 100 ? Math.round(100 - free) : null;
  const wifi = fresh ? wifiState(cafe) : null;
  return {
    fresh, kind: trust.kind, occ,
    level: occ == null ? null : occ < 50 ? 'free' : occ < 75 ? 'mid' : 'full',
    // Seat counts only from a measurement; never derived from a percentage or from people counts.
    seats: fresh && trust.kind !== 'demo' && Number.isInteger(cafe.live?.available_seats) ? cafe.live.available_seats : null,
    noise: fresh && Number.isInteger(cafe.sound) && cafe.sound >= 1 && cafe.sound <= 5 ? SS[cafe.sound].short : null,
    wifi: wifi?.known ? wifi.short.replace(/^Wi-Fi:\s*/, '') : null
  };
}

export function discoveryHTML({ query, filterCount }) {
  return `<div class="discovery">
    <section class="dis-hero" aria-label="Кафе санал болгох">
      <div class="dis-intro">
        <div class="dis-desktop-copy">
          ${categories.map(category => `<div class="dis-copy-panel" data-dis-copy="${category.key}">
            <span class="dis-kicker">${category.icon}${category.label}</span>
            <h1>${category.title}</h1><p>${category.text}</p>
          </div>`).join('')}
        </div>
        <h1 class="dis-mobile-heading">Кафе хайх</h1>
        <form class="dis-search" id="hs" role="search">
          <div class="dis-query"><span aria-hidden="true">${I.search}</span><input id="hq" type="search" name="q" aria-label="Кафе хайх" maxlength="120" value="${escapeHTML(query)}" placeholder="Кафе хайх…"><button type="submit" aria-label="Хайх"><span aria-hidden="true">${I.search}</span></button></div>
          ${settings(filterCount)}
        </form>
        <div class="dis-chips" role="group" aria-label="Зорилгоор шүүх">
          ${PURPOSES.map(([purpose, icon]) => `<button type="button" data-dis-purpose="${purpose}" aria-pressed="${F.purpose.has(purpose)}">${icon}<span>${purpose}</span></button>`).join('')}
        </div>
      </div>
      <div class="dis-showcase dis-stack" aria-label="Онцлох кафе" aria-roledescription="карусель">
        <div class="dis-sc-stage">
          <div class="dis-sc-back" aria-hidden="true"></div>
          <div class="dis-sc-front">
            <div class="dis-art"></div>
            <div class="dis-sc-bars" role="group" aria-label="Каруселийн удирдлага">
              ${categories.map(c => `<button type="button" data-dis-dot="${c.key}" aria-label="${c.label}" aria-current="false"></button>`).join('')}
              <button type="button" data-dis-pause aria-label="Автомат солилтыг зогсоох">Ⅱ</button>
            </div>
            <div class="dis-feature" aria-live="off"></div>
          </div>
          <span class="dis-sc-chip" data-dis-chip="seats" hidden><i aria-hidden="true">🪑</i><b></b></span>
          <span class="dis-sc-chip" data-dis-chip="noise" hidden><i aria-hidden="true">🔈</i><b></b></span>
          <span class="dis-sc-chip" data-dis-chip="wifi" hidden><i aria-hidden="true">📶</i><b></b></span>
          <div class="dis-sc-thumbs">
            <button class="dis-sc-prev" type="button" data-dis-step="-1" aria-label="Өмнөх санал">‹</button>
            <span class="dis-sc-list" role="group" aria-label="Онцлох кафенууд"></span>
            <button class="dis-sc-next" type="button" data-dis-step="1" aria-label="Дараах санал">›</button>
          </div>
        </div>
      </div>
    </section>
    <p class="dis-status" role="status"></p>
    <a class="dis-map" href="#explore">${I.map}<span><b><em>Газрын зураг</em> дээрээс кафе хайх</b><small>Байршлаар нь үзэж, очих газраа олоорой.</small></span>${expand}</a>
    <!-- «Танд ойрхон кафенууд» replaces the recommendation cards; they stay hidden so the carousel code keeps working. -->
    ${nearbyHTML()}
    <section class="dis-more" aria-labelledby="dis-more-title" hidden>
      <div class="dis-more-head"><h2 id="dis-more-title"><span aria-hidden="true">${I.star}</span><span class="dis-label-desktop">Танд санал болгох</span><span class="dis-label-mobile">Танд санал болгох</span></h2><button class="dis-tour" type="button" data-dis-tour aria-label="Хэрэглэх заавар">${I.info}</button><a href="#cafes">Бүгдийг харах ${I.arr}</a></div>
      <div class="dis-track" tabindex="0" aria-label="Ижил ангиллын кафенууд"></div>
    </section>
  </div>`;
}

function featureHTML(entry, category) {
  if (!entry) return '';
  const { cafe, reason } = entry;
  // The reason stays in the DOM for screen readers and tests; the card design has no description line.
  return `<article class="dis-sc-card" data-href="${cafeLink(cafe)}">
    <div class="dis-sc-top"><span class="dis-sc-tag">★ Онцлох кафе</span>${heart(cafe)}</div>
    <div class="dis-sc-info">
      <span class="dis-sc-live" data-dis-live></span>
      <h2><a href="${cafeLink(cafe)}">${escapeHTML(cafe.name)}</a></h2>
      <div class="dis-meta"><span data-dis-rating="${escapeHTML(cafe.id)}"></span>${isDemoCafe(cafe) ? '<span>Демо</span>' : ''}${cafe.district ? `<span>${escapeHTML(cafe.district)}</span>` : ''}<span data-dis-dist hidden></span></div>
      <p title="${escapeHTML(reason)}">${escapeHTML(reason)}</p>
      <div class="dis-sc-occ" data-dis-occ hidden>${'<i></i>'.repeat(10)}</div>
      <div class="dis-sc-actions"><button type="button" class="dis-sc-go" data-dis-go>☕ Очих</button><a class="dis-details" href="${cafeLink(cafe)}" aria-label="${escapeHTML(cafe.name)} дэлгэрэнгүй">Дэлгэрэнгүй</a></div>
    </div>
  </article>`;
}

function compactCard({ cafe, reason }, index, category) {
  return `<article class="dis-card dis-crop-${index}">
    <a href="${cafeLink(cafe)}">${art(category, false, index)}${artworkLabel}<strong>${escapeHTML(cafe.name)}</strong><small><span data-dis-rating="${escapeHTML(cafe.id)}"></span>${[cafe.district, isDemoCafe(cafe) ? 'Демо' : ''].filter(Boolean).map(escapeHTML).join(' · ')}</small>
      <span class="dis-card-detail">${reason ? `<span title="${escapeHTML(reason)}">${category.icon}<span>${escapeHTML(reason)}</span></span>` : ''}<i aria-hidden="true">${I.chev}</i></span>
    </a>
    ${heart(cafe)}
  </article>`;
}

export function bindDiscovery(root, { cafes, matches, onSearch, onMap, onFilters, onCategory, cardHTML, updateFilterUI }) {
  const controller = new AbortController(), { signal } = controller;
  const on = (element, event, action) => element.addEventListener(event, action, { signal });
  const el = selector => $(selector, root);
  const feature = el('.dis-feature'), track = el('.dis-track'), showcase = el('.dis-showcase');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const evidence = { menu: new Map(), promotions: new Map() };
  const ratings = new Map(), requests = new Map();
  const find = key => categories.find(c => c.key === key);
  let current = categories[0], requestVersion = 0, paused = false, hover = false;
  let tour = null, touching = null, visible = true, busy = false, afterInteraction = 0, renderedKey = '';
  let here = null, going = null, direction = 1, drag = null, dragged = false, stackKey = '';
  let pick = 0; // which café of the current category is on the front card
  const stage = el('.dis-sc-stage'), front = el('.dis-sc-front');
  const demoMode = () => cafes.length > 0 && cafes.every(isDemoCafe);
  const entryList = category => recommendationEntries(cafes.filter(matches), category, evidence, {
    staleAfterSec: platform.config.stale_after_sec ?? 900, demo: demoMode()
  });
  const cycle = () => categories.filter(c => c.key === 'near' || entryList(c).length);
  // The story order: up to STORY cafés per category, category after category, never the same café twice in a row.
  const units = () => {
    const list = [];
    for (const category of cycle()) for (const [index, entry] of entryList(category).slice(0, STORY).entries()) {
      if (list.length && list[list.length - 1].cafe.id === entry.cafe.id) continue;
      list.push({ category, pick: index, cafe: entry.cafe });
    }
    if (list.length > 1 && list[0].cafe.id === list[list.length - 1].cafe.id) list.pop();
    return list;
  };
  const position = list => Math.max(0, list.findIndex(unit => unit.category === current && unit.pick === pick));
  const shown = () => { const rows = entryList(current); return rows[pick] || rows[0]; };
  const dataOptions = { signal, timeout: 4500, retry: 0 };

  function loadRating(cafe) {
    if (!platform.online || isDemoCafe(cafe)) return;
    if (!ratings.has(cafe.id)) ratings.set(cafe.id,
      platform.api.get(`/cafes/${encodeURIComponent(cafe.id)}/ratings`, dataOptions)
        .then(data => ratingText(data, cafe.id)).catch(() => ''));
    ratings.get(cafe.id).then(value => {
      if (signal.aborted || !value) return;
      for (const target of $$('[data-dis-rating]', root)) {
        if (target.dataset.disRating !== cafe.id) continue;
        target.textContent = `★ ${value}`;
        target.setAttribute('aria-label', `Үнэлгээ 5-аас ${value}`);
      }
    });
  }

  function render({ manual = false, notice = '' } = {}) {
    updateFilterUI(root);
    const rows = entryList(current);
    if (pick >= Math.min(rows.length, STORY)) pick = 0;
    const available = cycle();
    const error = platform.catalogueStatus === 'error' && !cafes.length;
    const first = rows[pick], additional = rows.filter((_, index) => index !== pick);
    const artwork = el('.dis-art'), artKey = current.key + ':' + pick + ':' + photoUrl(first?.cafe);
    if (artwork.dataset.category !== artKey) {
      artwork.innerHTML = photoHTML(first?.cafe, current) + (photoUrl(first?.cafe) ? '' : artworkLabel);
      artwork.dataset.category = artKey;
    }
    const displayed = additional.slice(0, 4);
    const key = JSON.stringify([current.key, first?.cafe.id, first?.reason, first?.cafe.name, first?.cafe.district,
      displayed.map(({ cafe, reason }) => [cafe.id, cafe.name, cafe.district, reason]), error]);
    const demo = demoMode();
    $$('[data-dis-copy]', root).forEach(panel => {
      const category = find(panel.dataset.disCopy);
      panel.toggleAttribute('data-active', category === current);
      if (demoDescriptions[category.key]) {
        const text = demo ? demoDescriptions[category.key] : category.text;
        const paragraph = $('p', panel);
        if (paragraph.textContent !== text) paragraph.textContent = text;
      }
    });
    feature.setAttribute('aria-live', manual || notice ? 'polite' : 'off');
    if (key !== renderedKey) {
      const focus = document.activeElement;
      const restore = track.contains(focus) || feature.contains(focus) ? focus.getAttribute('data-fav') || focus.getAttribute('href') : '';
      feature.innerHTML = featureHTML(first, current) || `<div class="dis-empty"><h2>${error ? 'Кафены мэдээллийг ачаалж чадсангүй' : 'Тохирох кафе олдсонгүй'}</h2>${error ? '<button type="button" data-dis-retry>Дахин оролдох</button>' : ''}</div>`;
      track.innerHTML = displayed.length ? displayed.map((entry, index) => compactCard(entry, index, current)).join('') : '<p>Одоогоор өөр санал алга.</p>';
      track.scrollLeft = 0;
      if (restore) {
        const replacement = $$('a,[data-fav]', root).find(node => (node.getAttribute('data-fav') || node.getAttribute('href')) === restore);
        (replacement || el('#hq')).focus({ preventScroll: true });
      }
      renderedKey = key;
      if (first) loadRating(first.cafe);
      if (matchMedia('(min-width: 821px)').matches) displayed.forEach(({ cafe }) => loadRating(cafe));
    }
    el('.dis-status').textContent = notice;
    $$('[data-dis-purpose]', root).forEach(button => button.setAttribute('aria-pressed', F.purpose.has(button.dataset.disPurpose)));
    $$('[data-dis-category]', root).forEach(button => {
      const category = find(button.dataset.disCategory);
      button.setAttribute('aria-pressed', category === current);
      button.disabled = Boolean(category.source && !platform.online && !demoMode());
    });
    $$('[data-dis-dot]', root).forEach(button => {
      const category = find(button.dataset.disDot);
      button.hidden = !available.includes(category);
      button.setAttribute('aria-current', category === current);
    });
    const stories = units().length;
    $$('[data-dis-step],[data-dis-pause]', root).forEach(button => { button.hidden = stories < 2 });
    root.classList.toggle('dis-no-motion', Prefs.reduced || motion.matches);
    renderStack(available, rows);
    updateLive(first?.cafe);
  }

  // Back cards (the next two cafés of the story) and the category thumbnails, rebuilt only when they change.
  function renderStack(available, rows) {
    const list = units(), index = position(list);
    // Owner photos for the cafés on and behind the front card; render again once a photo is known.
    loadCafeImages(list.slice(index, index + 3).map(unit => unit.cafe)).then(found => { if (found && !signal.aborted) render(); });
    const at = n => list[(index + n) % list.length];
    const firstOf = category => category === current ? rows[0]?.cafe : entryList(category)[0]?.cafe;
    const behind = list.length > 2 ? [at(2), at(1)] : list.length > 1 ? [at(1)] : [];
    const key = JSON.stringify([available.map(c => c.key + ':' + (firstOf(c)?.id || '')), current.key + ':' + pick, behind.map(unit => unit.cafe.id)]);
    if (key === stackKey) return;
    const changed = stackKey && JSON.parse(stackKey)[1] !== current.key + ':' + pick;
    stackKey = key;
    el('.dis-sc-back').innerHTML = behind.map((unit, i) => `<div class="dis-sc-card-back k${behind.length - i + 1}">${photoHTML(unit.cafe, unit.category)}</div>`).join('');
    el('.dis-sc-list').innerHTML = available.length > 1 ? available.map(category => {
      const cafe = firstOf(category), src = photoUrl(cafe) || asset(exampleArt[category.key][0]);
      return `<button type="button" data-dis-thumb="${category.key}" aria-pressed="${category === current}" aria-label="${escapeHTML(category.label + (cafe ? ': ' + cafe.name : ''))}"><img src="${escapeHTML(src)}" alt="" width="38" height="38" loading="lazy" decoding="async"></button>`;
    }).join('') : '';
    // The new front card comes forward from the back of the stack (or from the left when going back).
    if (changed && !(Prefs.reduced || motion.matches)) {
      front.classList.remove('dis-sc-in-next', 'dis-sc-in-prev');
      void front.offsetWidth;
      front.classList.add(direction < 0 ? 'dis-sc-in-prev' : 'dis-sc-in-next');
    }
  }

  // Live pill, occupancy bar, distance and floating chips: updated in place on every live event.
  function updateLive(cafe) {
    const live = cafe ? liveOf(cafe, platform.config.sensor_stale_after_sec ?? 30) : null;
    const pill = el('[data-dis-live]');
    if (pill) {
      const text = live?.fresh ? [KIND_LABEL[live.kind], live.level && LEVELS[live.level]].filter(Boolean).join(' · ') : 'Шууд хэмжилтгүй';
      const html = `${live?.fresh ? `<i data-level="${live.level || 'none'}"></i>` : ''}${escapeHTML(text)}`;
      if (pill.innerHTML !== html) pill.innerHTML = html;
      pill.classList.toggle('is-muted', !live?.fresh);
    }
    const bar = el('[data-dis-occ]');
    if (bar) {
      bar.hidden = live?.occ == null;
      const filled = live?.occ == null ? 0 : Math.round(live.occ / 10);
      $$('i', bar).forEach((segment, i) => segment.classList.toggle('on', i < filled));
      if (live?.occ != null) bar.setAttribute('aria-label', `Одоо ${live.occ}% дүүрсэн`);
      bar.setAttribute('role', 'img');
    }
    const dist = el('[data-dis-dist]');
    if (dist) {
      const metres = here && cafe && !isDemoCafe(cafe) ? distanceMetres(here, cafeLngLat(cafe)) : null;
      dist.hidden = metres == null;
      dist.textContent = metres == null ? '' : distanceText(metres);
    }
    const values = { seats: live?.seats == null ? '' : `${live.seats} сул суудал`, noise: live?.noise || '', wifi: live?.wifi || '' };
    $$('[data-dis-chip]', root).forEach(chip => {
      const text = values[chip.dataset.disChip];
      chip.hidden = !text;
      if ($('b', chip).textContent !== text) $('b', chip).textContent = text;
    });
  }

  // «Очих»: the existing going flow (phone sign-in → arrival time → optional pre-order).
  async function startGoing(cafe) {
    const { GoingPanel } = await import('../going/going.js');
    if (signal.aborted) return;
    going?.destroy();
    going = mount(GoingPanel, document.createElement('div'), { cafe });
    await going.load();
    if (signal.aborted) return;
    if (going.state.active) toast('Танд идэвхтэй «Очих» байна. Нэг удаад нэг л газар очихоор бүртгүүлнэ.');
    else going.start();
  }

  async function enrich(source, limit = 12) {
    const candidates = cafes.filter(c => matches(c) && !isDemoCafe(c));
    // The automatic preview samples four cafes. Explicit category requests can check up to twelve.
    const selected = candidates.slice(0, limit);
    const key = source + ':' + JSON.stringify(selected.map(c => c.id));
    const cached = requests.get(key);
    if (cached && cached.until > Date.now()) return cached.promise;
    const request = { until: Infinity };
    request.promise = (async () => {
      let failures = 0;
      for (let i = 0; i < selected.length && !signal.aborted; i += 3) {
        await Promise.all(selected.slice(i, i + 3).map(async cafe => {
          try {
            const params = source === 'menu' ? '?limit=100' : '?state=active&limit=1';
            const data = await platform.api.get(`/cafes/${encodeURIComponent(cafe.id)}/${source}${params}`, dataOptions);
            if (source === 'menu') evidence.menu.set(cafe.id, publishedMenuGroups(data));
            else {
              evidence.promotions.delete(cafe.id);
              const item = activePromotion(data);
              // A scheduled promotion can change at the next local minute boundary.
              if (item) evidence.promotions.set(cafe.id, { item, until: Math.floor(Date.now() / 60000) * 60000 + 60000 });
            }
          } catch { failures++; }
        }));
      }
      request.until = failures ? 0 : source === 'menu' ? Date.now() + 60000 : Math.floor(Date.now() / 60000) * 60000 + 60000;
      return { failures, limited: candidates.length > selected.length };
    })();
    if (requests.size >= 16) requests.delete(requests.keys().next().value);
    requests.set(key, request);
    return request.promise;
  }

  async function select(category) {
    const version = ++requestVersion;
    afterInteraction = Date.now();
    busy = Boolean(category.source && !demoMode());
    let result = {};
    if (busy) {
      render({ manual: true, notice: 'Саналын мэдээлэл ачаалж байна…' });
      result = await enrich(category.source);
      if (signal.aborted || version !== requestVersion) return;
    }
    busy = false;
    const hasEntries = category.key === 'near' || entryList(category).length > 0;
    current = hasEntries ? category : categories[0]; pick = 0;
    const notice = [
      result.failures ? 'Зарим кафены мэдээлэл ачаалагдсангүй.' : '',
      !hasEntries ? `«${category.label}» ангилалд баталгаатай санал олдсонгүй.` : '',
      result.limited ? 'Эхний 12 кафены мэдээллийг шалгалаа.' : ''
    ].filter(Boolean).join(' ');
    render({ manual: true, notice });
  }

  // A category chip opens the map with that category's cafés.
  async function openCategoryMap(category) {
    if (category.source && !demoMode()) await enrich(category.source);
    if (signal.aborted) return;
    const ids = category.key === 'near' ? null : entryList(category).map(entry => entry.cafe.id);
    onCategory(category, ids);
  }

  // The next or previous story: the next café of this category, then the next category.
  function step(towards, manual = false) {
    direction = towards;
    const list = units();
    if (list.length < 2) return;
    const unit = list[(position(list) + towards + list.length) % list.length];
    if (manual) { requestVersion++; busy = false; afterInteraction = Date.now() }
    current = unit.category; pick = unit.pick;
    render({ manual });
    showProgress(0);
  }

  on(root, 'click', async event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-dis-tour')) { tour?.end(false); tour = createTour(() => { tour = null }) }
    if (button.hasAttribute('data-dis-map')) onMap();
    if (button.hasAttribute('data-dis-filter')) onFilters(button);
    if (button.hasAttribute('data-dis-step')) step(Number(button.dataset.disStep), true);
    if (button.hasAttribute('data-dis-pause')) {
      paused = !paused;
      afterInteraction = Date.now();
      button.textContent = paused ? '▶' : 'Ⅱ';
      button.setAttribute('aria-label', paused ? 'Автомат солилтыг үргэлжлүүлэх' : 'Автомат солилтыг зогсоох');
    }
    if (button.dataset.disCategory) { openCategoryMap(find(button.dataset.disCategory)); return }
    // A purpose narrows the whole home page (stories, nearby cafés) and the café list and map.
    if (button.dataset.disPurpose) {
      const purpose = button.dataset.disPurpose;
      F.purpose.has(purpose) ? F.purpose.delete(purpose) : F.purpose.add(purpose);
      requestVersion++; busy = false; afterInteraction = Date.now(); pick = 0;
      updateFilterUI(root); refresh();
      return;
    }
    const category = button.dataset.disDot || button.dataset.disThumb;
    if (category) { direction = 1; select(find(category)); }
    if (button.hasAttribute('data-dis-go')) {
      const cafe = shown()?.cafe;
      if (cafe) startGoing(cafe).catch(() => toast('«Очих»-ыг нээж чадсангүй. Дахин оролдоно уу.'));
    }
    if (button.hasAttribute('data-dis-retry')) {
      if (!platform.online) { location.reload(); return }
      button.disabled = true;
      render({ manual: true, notice: 'Кафены мэдээлэл ачаалж байна…' });
      try { await loadCatalogue({ signal }) } catch { /* The catalogue state supplies the error view. */ }
      if (!signal.aborted) render({ manual: true });
    }
  });
  on(el('#hs'), 'submit', event => { event.preventDefault(); onSearch(el('#hq').value.trim()) });
  // Pause only while the pointer is on the featured café itself, not anywhere on the page.
  on(showcase, 'pointerenter', e => { if (e.pointerType === 'mouse') hover = true });
  on(showcase, 'pointerleave', e => { if (e.pointerType === 'mouse') { hover = false; afterInteraction = Date.now() } });
  on(root, 'pointerdown', () => { afterInteraction = Date.now() });
  on(root, 'focusout', () => { afterInteraction = Date.now() });
  on(track, 'scroll', () => { if (!track.scrollLeft) return; afterInteraction = Date.now() });
  on(showcase, 'touchstart', e => {
    if (e.touches.length !== 1 || e.target.closest('button,input')) return;
    const t = e.touches[0];
    touching = { x: t.clientX, y: t.clientY, id: t.identifier };
  });
  on(showcase, 'touchcancel', () => { touching = null });
  on(showcase, 'touchend', e => {
    const start = touching;
    touching = null;
    const touch = start && [...e.changedTouches].find(t => t.identifier === start.id);
    if (!touch) return;
    const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
    if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.4) step(dx < 0 ? 1 : -1, true);
  });
  // Mouse/pen drag on the card stack: left = next, right = previous. A drag never opens the café.
  on(stage, 'pointerdown', e => {
    if (e.pointerType === 'touch' || e.button !== 0 || e.target.closest('button,input')) return;
    drag = { x: e.clientX, y: e.clientY };
  });
  on(stage, 'pointermove', e => {
    if (drag) { stage.style.setProperty('--drag', `${Math.max(-60, Math.min(60, e.clientX - drag.x))}px`); return; }
    if (e.pointerType !== 'mouse' || Prefs.reduced || motion.matches || !front.contains(e.target)) return;
    const box = front.getBoundingClientRect();
    stage.style.setProperty('--tx', `${(((e.clientX - box.left) / box.width) - .5) * 6}deg`);
    stage.style.setProperty('--ty', `${(.5 - ((e.clientY - box.top) / box.height)) * 6}deg`);
  });
  const endDrag = e => {
    if (!drag) return;
    const dx = e.clientX - drag.x; drag = null;
    stage.style.removeProperty('--drag');
    if (Math.abs(dx) > 60) { dragged = true; step(dx < 0 ? 1 : -1, true); setTimeout(() => { dragged = false }, 0) }
  };
  on(stage, 'pointerup', endDrag);
  on(stage, 'pointercancel', () => { drag = null; stage.style.removeProperty('--drag') });
  on(front, 'pointerleave', () => { stage.style.removeProperty('--tx'); stage.style.removeProperty('--ty') });
  stage.addEventListener('click', e => { if (dragged) { e.preventDefault(); e.stopPropagation() } }, { capture: true, signal });
  // The stage is drawn at a fixed size and scaled down to fit narrow columns.
  const fit = () => { const base = matchMedia('(max-width: 820px)').matches ? 360 : 561; /* 360: room for the rotated back cards */ showcase.style.setProperty('--k', Math.min(1, showcase.clientWidth / base).toFixed(4)) };
  const sizer = new ResizeObserver(fit); sizer.observe(showcase); fit();
  // Distance only when the visitor has already allowed location; this never shows a permission prompt.
  if (navigator.geolocation && window.isSecureContext && navigator.permissions?.query) {
    navigator.permissions.query({ name: 'geolocation' }).then(state => {
      if (signal.aborted || state.state !== 'granted') return;
      navigator.geolocation.getCurrentPosition(pos => {
        if (signal.aborted) return;
        here = [pos.coords.longitude, pos.coords.latitude];
        updateLive(shown()?.cafe);
      }, () => { }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
    }).catch(() => { });
  }
  const observer = new IntersectionObserver(entries => { visible = entries.some(e => e.isIntersecting) });
  observer.observe(showcase);
  on(motion, 'change', () => render());
  let next = Date.now() + 7000;
  const timer = setInterval(() => {
    if (['promo', 'seats'].includes(current.key) && !entryList(current).length) { current = categories[0]; pick = 0; render() }
    if (paused || busy || hover || touching || drag || !visible || document.hidden || Prefs.reduced || motion.matches ||
      showcase.contains(document.activeElement) || $('#modal .mdl') || tour) {
      next = Date.now() + 7000;
      showProgress(0);
      return;
    }
    if (Date.now() >= Math.max(next, afterInteraction + 7000)) { step(1); next = Date.now() + 7000 }
    showProgress(1 - (Math.max(next, afterInteraction + 7000) - Date.now()) / 7000);
  }, 500);
  // Story bars, one per category: finished categories full; the active one fills café by café
  // while the 7 s timer runs for each of its cafés.
  function showProgress(part) {
    const available = cycle(), index = available.indexOf(current);
    const mine = units().filter(unit => unit.category === current), at = Math.max(0, mine.findIndex(unit => unit.pick === pick));
    const done = mine.length ? (at + Math.max(0, Math.min(1, part))) / mine.length : Math.max(0, Math.min(1, part));
    $$('[data-dis-dot]', root).forEach(button => {
      const place = available.indexOf(find(button.dataset.disDot));
      button.style.setProperty('--p', place < index ? 1 : place === index ? done.toFixed(3) : 0);
    });
  }
  const nearby = mountNearby(el('.dis-near'), { cafes, cardHTML, filter: matches });
  // A real photo that cannot load: the labelled example photograph instead.
  on(root, 'error', event => {
    const img = event.target; if (!img.matches?.('img[data-dis-photo]')) return;
    const category = find(img.dataset.disPhoto) || categories[0], front = img.closest('.dis-art');
    img.outerHTML = art(category, true) + (front ? artworkLabel : '');
    if (front) front.dataset.category = '';
  }, true);
  function refresh() {
    if (current.key !== 'near' && !entryList(current).length) { current = categories[0]; pick = 0; }
    render();
    nearby.refresh();
  }
  const prime = setTimeout(() => {
    if (!platform.online || !cafes.some(c => !isDemoCafe(c))) return;
    Promise.all(['menu', 'promotions'].map(source => enrich(source, 4))).then(() => {
      if (!signal.aborted && !busy) refresh();
    });
  }, 650);
  const unsub = ['cafe:updated', 'catalog:changed'].map(type => platform.bus.on(type, refresh));
  render();
  showProgress(0);
  return { refresh, destroy() { controller.abort(); nearby.destroy(); going?.destroy(); tour?.end(false); observer.disconnect(); sizer.disconnect(); clearInterval(timer); clearTimeout(prime); unsub.forEach(fn => fn()) } };
}
