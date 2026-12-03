// «Ойролцоох кафенууд»: the real map (same as the main map, showing only the nearest
// cafés) on the left and the cafés as cards with a photo on the right, four at a time with
// dots for the rest.
// The section follows the four purpose buttons under the home search (Сурах · Ажиллах ·
// Найзуудтай · Тухтай, discovery.js) through `filter`. Its own buttons under the heading
// (Сул суудал · Wi-Fi · Чимээ) only change what the map pins show: one value per café, so the
// nearby cafés can be compared at a glance (styles/discovery.css, `[data-show]`). Wi-Fi is shown as
// a percentage of the best of these cafés (the best one = 100%); Чимээ as a speaker icon with one to
// five lines (the website's levels Нам гүм … Чанга) with a legend and dB ranges under the buttons.
// See compare.js.
// Location: when the home page opens, a small banner asks whether to use the visitor's
// location. The browser's own permission prompt appears only after «Байршил ашиглах»; a visitor
// who already allowed it is located without the banner. The position is used only in the
// browser, never stored or sent. Without it, distances are measured from Сүхбаатарын талбай,
// and the section says so.
import { $, $$ } from '../../dom.js';
import { escapeHTML } from '../../../framework/index.js';
import { I } from '../../icons.js';
import { buildMap } from '../../map.js';
import { cafeLngLat } from '../../map-gl.js';
import { MAP_CONFIG } from '../../map-config.js';
import { wifiSVG } from '../../components/atmosphere.js';
import { toast } from '../../components/feedback.js';
import { loadMenuSummaries, menuPhoto } from '../menu/menu-summary.js';
import { cafeImage, loadCafeImages } from '../../services/cafe-images.js';
import { relative, soundLevel, soundIcon, soundDbText, SOUND_WORDS, SOUND_DB } from './compare.js';
import { platform } from '../../services/platform.js';

const CITY_CENTRE = [106.9176, 47.9188];          // Сүхбаатарын талбай
const SHOWN = 6, PER_PAGE = 4;
const EXAMPLE_ART = ['cafe-interior-desktop.webp', 'cafe-work-desktop.webp', 'cafe-bakery-desktop.webp', 'cafe-dessert.webp'];
// What the map pins show: the keys match `[data-show]` in styles/discovery.css.
const SHOWS = [['seats', I.seat, 'Сул суудал'], ['wifi', wifiSVG(3, 16), 'Wi-Fi'], ['sound', I.sndOn, 'Чимээ']];
const HINTS = {
  seats: 'Кафе бүрийн сул суудлын хувь',
  wifi: 'Эдгээр кафены хамгийн сайн Wi-Fi-тай нь = 100%',
  // The legend for the speaker icons on the map.
  sound: [1, 2, 3, 4, 5].map(level => `<span class="snd-key">${soundIcon(level, 20)}<b>${SOUND_WORDS[level]}</b><small class="num">${SOUND_DB[level]}</small></span>`).join('')
};
let remembered = null;                              // this visit only; never stored or sent
let answered = false;                               // the visitor answered the location banner this visit

export function distanceMetres([lng1, lat1], [lng2, lat2]) {
  const rad = d => d * Math.PI / 180, dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}
const distanceText = m => m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} м` : `${(m / 1000).toFixed(1)} км`;
const walkText = m => `${Math.max(1, Math.round(m / 80))} мин`;
const insideCity = ([lng, lat]) => { const [[w, s], [e, n]] = MAP_CONFIG.cityBounds; return lng >= w && lng <= e && lat >= s && lat <= n; };
const hash = id => [...String(id)].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7);

export function nearbyHTML() {
  return `<section class="dis-near" aria-labelledby="dis-near-title">
      <div class="dis-near-head">
        <h2 id="dis-near-title">Ойролцоох кафенууд</h2>
        <p class="dis-near-status"><span role="status"></span> <button type="button" class="dis-near-locate" data-near-locate hidden>${I.locate}Байршлаа ашиглах</button></p>
        <div class="dis-near-chips" role="group" aria-label="Газрын зураг дээр харьцуулах">
          ${SHOWS.map(([key, icon, label]) => `<button type="button" data-near-show="${key}" aria-pressed="false">${icon}<span>${label}</span></button>`).join('')}
        </div>
        <p class="dis-near-hint" hidden></p>
      </div>
      <div class="dis-near-body">
        <div class="dis-near-map" aria-label="Ойролцоох кафенуудын газрын зураг"></div>
        <div class="dis-near-right">
          <div class="dis-near-cards"></div>
          <div class="dis-near-dots" role="group" aria-label="Кафены жагсаалтын хуудас"></div>
        </div>
      </div>
      <a class="dis-near-all" href="#cafes">Бүх кафе харах →</a>
    </section>`;
}

// The photo above each card: a real menu photo from the café when it has one, otherwise
// example art that is clearly labelled as an example.
// Order: the owner's cover or gallery photo, a real menu photo, then the labelled example photograph.
function photoHTML(cafe, metres) {
  const real = cafeImage(cafe.id) || menuPhoto(cafe.id);
  const art = 'js/features/home/' + EXAMPLE_ART[hash(cafe.id) % EXAMPLE_ART.length];
  return `<figure class="cc-photo">
      <img src="${real || art}" alt="" loading="lazy" decoding="async"${real ? ` data-fallback="${art}"` : ''}>
      <span class="cc-photo-label"${real ? ' hidden' : ''}>Жишээ зураг</span>
      <span class="cc-photo-dist">${distanceText(metres)} · ${walkText(metres)}</span>
    </figure>`;
}

export function mountNearby(section, { cafes, cardHTML, filter = () => true }) {
  const mapHost = $('.dis-near-map', section), cards = $('.dis-near-cards', section), dots = $('.dis-near-dots', section);
  const status = $('.dis-near-status [role="status"]', section), locateButton = $('[data-near-locate]', section);
  const controller = new AbortController(), { signal } = controller;
  const on = (el, type, fn, opts = {}) => el.addEventListener(type, fn, { ...opts, signal });
  let map = null, origin = remembered, own = Boolean(remembered), nearest = [], purpose = null, show = null, page = 0, pageHeight = 0;
  // Location permission: 'granted' | 'prompt' | 'denied' | 'unavailable' (no HTTPS, no API, or blocked for this site).
  let permission = remembered ? 'granted' : 'checking', locating = false, ask = null;

  function render() {
    const from = origin || CITY_CENTRE;
    nearest = cafes.filter(cafe => filter(cafe) && (!purpose || cafe.tags?.includes(purpose)))
      .map(cafe => ({ cafe, metres: distanceMetres(from, cafeLngLat(cafe)) }))
      .sort((a, b) => a.metres - b.metres).slice(0, SHOWN);
    const pages = Math.max(1, Math.ceil(nearest.length / PER_PAGE));
    page = Math.min(page, pages - 1);
    cards.innerHTML = nearest.slice(page * PER_PAGE, (page + 1) * PER_PAGE)
      .map(({ cafe, metres }) => cardHTML(cafe, {
        top: photoHTML(cafe, metres),
        meta: escapeHTML(cafe.hours || ''),                                              // opening hours (the walking time is on the photo badge)
        lamp: true                                                                       // open/closed lamp before the tags
      })).join('')
      || '<p class="dis-near-empty">Ойролцоо тохирох кафе олдсонгүй.</p>';
    // The second page keeps the height of the first, so the map and the layout do not jump.
    if (page === 0) { cards.style.minHeight = ''; pageHeight = cards.offsetHeight; } else cards.style.minHeight = pageHeight + 'px';
    dots.innerHTML = pages > 1 ? Array.from({ length: pages }, (_, i) =>
      `<button type="button" data-near-page="${i}" aria-label="${i + 1}-р хуудас"${i === page ? ' aria-current="true"' : ''}></button>`).join('') : '';
    const where = own ? 'Танд' : 'Сүхбаатарын талбайд', canAsk = !own && permission === 'prompt';
    const blocked = !own && (permission === 'denied' || permission === 'unavailable');
    status.textContent = locating ? 'Таны байршлыг тодорхойлж байна…'
      : `${purpose ? `«${purpose}» · ` : ''}${where} хамгийн ойр ${nearest.length} кафе${blocked ? ' (таны байршлыг ашиглах боломжгүй)' : ''}`;
    locateButton.hidden = locating || !canAsk;
    $$('[data-near-purpose]', section).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.nearPurpose === purpose)));
    $$('[data-near-show]', section).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.nearShow === show)));
    mapHost.dataset.show = show || '';
    const hint = $('.dis-near-hint', section);
    hint.hidden = !show; hint.classList.toggle('is-legend', show === 'sound');
    const hintHTML = show ? HINTS[show] : '';
    if (hint.innerHTML !== hintHTML) hint.innerHTML = hintHTML;
    paint();
    if (map) {
      map.dim(new Set(nearest.map(({ cafe }) => cafe.id)));          // the map shows only these cafés
      map.showNearby(from, nearest.map(({ cafe }) => cafeLngLat(cafe)), { you: own });
    }
  }

  // Wi-Fi pins: the percentage replaces the word, and the best café is highlighted.
  // Чимээ pins: the speaker icon with one to five lines and the dB beside it (see soundDbText).
  // Markers are drawn by the map (and redrawn on live updates), so this runs again whenever they change.
  function paint() {
    const shown = nearest.map(({ cafe }) => cafe), wifi = relative(shown, 'wifi');
    const byId = new Map(shown.map(cafe => [cafe.id, cafe]));
    for (const marker of $$('.mk[data-mk]', mapHost)) {
      const id = marker.dataset.mk, cafe = byId.get(id);
      if (!cafe) continue;
      const wifiLabel = $('.mk-v-wifi', marker), value = wifi.get(id);
      if (wifiLabel && value && wifiLabel.textContent !== value.text) wifiLabel.textContent = value.text;
      const soundLabel = $('.mk-v-sound', marker), level = soundLevel(cafe);
      const db = soundDbText(cafe, { staleAfterSec: platform.config.sensor_stale_after_sec ?? 30 }), key = level + '|' + db.text;
      if (soundLabel && soundLabel.dataset.key !== key) {
        soundLabel.dataset.key = key;
        soundLabel.innerHTML = soundIcon(level) + (db.text ? `<small class="num${db.measured ? ' is-measured' : ''}">${db.text}</small>` : '');
        soundLabel.title = !level && !db.text ? SOUND_WORDS[0]
          : `${level ? SOUND_WORDS[level] + ' · ' : ''}${db.measured ? `${db.text} (хэмжсэн)` : `${SOUND_DB[level]} (түвшний хүрээ)`}`;
      }
      marker.classList.toggle('near-best', show === 'wifi' && Boolean(value?.best));
    }
  }
  const markersChanged = new MutationObserver(paint);
  markersChanged.observe(mapHost, { childList: true, subtree: true });

  // Real photos come from the cafés' menus; the cards update when they arrive.
  const loadPhotos = () => Promise.all([loadMenuSummaries(nearest.map(({ cafe }) => cafe), { signal }), loadCafeImages(nearest.map(({ cafe }) => cafe))]).then(() => { if (!signal.aborted) render(); });

  // The real map is loaded only when the section comes close to the screen.
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(e => e.isIntersecting) || map) return;
    observer.disconnect();
    map = buildMap(mapHost, { interactive: true, cooperative: true, onSelect: id => { if (id) location.hash = 'cafe-' + encodeURIComponent(id); } });
    render();
  }, { rootMargin: '300px 0px' });
  observer.observe(section);

  on(section, 'click', e => {
    const p = e.target.closest('[data-near-purpose]'), s = e.target.closest('[data-near-show]'), d = e.target.closest('[data-near-page]');
    if (p) { purpose = purpose === p.dataset.nearPurpose ? null : p.dataset.nearPurpose; page = 0; render(); loadPhotos(); }
    if (s) { show = show === s.dataset.nearShow ? null : s.dataset.nearShow; render(); }
    if (d) { page = Number(d.dataset.nearPage); render(); }
    if (e.target.closest('[data-near-locate]')) { answered = true; hideAsk(); locate(); }
  });
  // A menu photo that fails to load is replaced by the labelled example art.
  on(cards, 'error', e => {
    const img = e.target; if (!img.matches?.('.cc-photo img[data-fallback]')) return;
    img.src = img.dataset.fallback; img.removeAttribute('data-fallback'); img.nextElementSibling.hidden = false;
  }, { capture: true });
  const cardId = card => decodeURIComponent(card.dataset.href.slice(6));
  on(cards, 'pointerover', e => { const card = e.target.closest('[data-href]'); if (card) map?.hover(cardId(card), true); });
  on(cards, 'pointerout', e => { const card = e.target.closest('[data-href]'); if (card) map?.hover(cardId(card), false); });

  // Asks the browser for the position (this shows the browser's own prompt the first time).
  function locate({ quiet = false } = {}) {
    if (permission === 'unavailable') return;
    locating = true; render();
    navigator.geolocation.getCurrentPosition(pos => {
      if (signal.aborted) return;
      locating = false; permission = 'granted';
      const here = [pos.coords.longitude, pos.coords.latitude];
      if (insideCity(here)) { remembered = origin = here; own = true; }
      else if (!quiet) toast('Та Улаанбаатар хотоос гадна байна.');
      render(); loadPhotos();
    }, err => {
      if (signal.aborted) return;
      locating = false;
      if (err.code === 1) permission = 'denied';
      if (!quiet) toast(err.code === 1 ? 'Байршил ашиглах зөвшөөрөл олгогдоогүй байна.' : 'Байршлыг тодорхойлж чадсангүй.');
      render();
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  }

  // The banner shown when the home page opens. It lives on <body> so it stays on screen while the
  // visitor scrolls, and it is removed with the home page.
  function showAsk() {
    ask = document.createElement('aside');
    ask.className = 'loc-ask';
    ask.setAttribute('aria-labelledby', 'loc-ask-title');
    ask.innerHTML = `<span class="loc-ask-ic" aria-hidden="true">${I.pin}</span>
      <div class="loc-ask-txt"><b id="loc-ask-title">Танд ойр кафег харуулах уу?</b>
        <small>Байршлыг зөвхөн таны хөтөч дотор ашиглана, хадгалахгүй, илгээхгүй.</small></div>
      <div class="loc-ask-act">
        <button type="button" class="btn btn-p" data-loc-allow>Байршил ашиглах</button>
        <button type="button" class="btn" data-loc-skip>Одоо биш</button>
      </div>`;
    ask.addEventListener('click', e => {
      if (e.target.closest('[data-loc-allow]')) { answered = true; hideAsk(); locate(); }
      else if (e.target.closest('[data-loc-skip]')) { answered = true; hideAsk(); render(); }
    }, { signal });
    document.body.append(ask);
  }
  function hideAsk() { ask?.remove(); ask = null; }

  async function permissionState() {
    if (!navigator.geolocation || !window.isSecureContext) return 'unavailable';
    // A site that turns location off (Permissions-Policy: geolocation=()) can never show the prompt.
    if (document.featurePolicy && !document.featurePolicy.allowsFeature('geolocation')) return 'unavailable';
    try {
      const result = await navigator.permissions.query({ name: 'geolocation' });
      // The visitor can change it in the site settings while the page is open.
      result.addEventListener('change', () => {
        permission = result.state;
        if (permission === 'granted' && !own) { hideAsk(); locate({ quiet: true }); } else render();
      }, { signal });
      return result.state;
    } catch { return 'prompt'; }                    // Safari without the Permissions API: ask with the banner
  }

  render();
  loadPhotos();
  if (!remembered) permissionState().then(state => {
    if (signal.aborted) return;
    permission = state;
    if (state === 'granted') locate({ quiet: true });           // allowed before: no banner, no prompt
    else if (state === 'prompt' && !answered) showAsk();
    render();
  });

  return {
    refresh() { render(); loadPhotos(); },
    destroy() { controller.abort(); hideAsk(); observer.disconnect(); markersChanged.disconnect(); map?.destroy(); map = null; }
  };
}
