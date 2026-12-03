import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { delay, deterministicClock, root, startBrowser } from './support/browser.mjs';

const visual = process.argv.includes('--visual');
const label = process.env.CAPTURE_LABEL || 'after';
const source = process.env.SITE_ROOT ? resolve(process.env.SITE_ROOT) : root;
const output = join(root, '.artifacts', label);
await mkdir(output, { recursive: true });
const browser = await startBrowser(source);
const { origin, send, evaluate, events } = browser;
const failures = [], checks = [], measurements = {};
const check = async (name, callback) => {
  try { await callback(); checks.push(name); console.log(`PASS ${name}`); }
  catch (error) { failures.push({ name, error: error.stack }); console.error(`FAIL ${name}: ${error.message}`); }
};
async function waitFor(expression) {
  for (let n = 0; n < 100; n++) { if (await evaluate(expression)) return; await delay(50); }
  console.error(await evaluate(`({url:location.href,ready:document.readyState,body:document.body?.innerText.slice(0,200)})`));
  console.error(events.filter(e => ['Runtime.exceptionThrown','Network.loadingFailed'].includes(e.method)));
  throw new Error(`Not ready: ${expression}`);
}
let navigation = 0;
async function navigate(hash) {
  const start = events.length;
  await send('Page.navigate', { url: origin + '/?case=' + ++navigation + hash });
  for (let n = 0; n < 200 && !events.slice(start).some(e => e.method === 'Page.loadEventFired'); n++) await delay(50);
  await waitFor(`!!document.querySelector('#app > :not(.platform-loading)')`);
  await evaluate(`document.fonts.ready`);
  if (hash === '#cafe-A' || hash === '#staff') await waitFor(`!!document.querySelector('canvas')`);
  await delay(100);
}
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const input = (selector, value) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', {bubbles:true})); })()`);
try {
  // Keep captures reproducible offline; both revisions use the same fallback fonts.
  // The real map (MapLibre CDN + OpenFreeMap tiles) is blocked here, so every original check runs
  // offline against the automatic SVG fallback. The real map has its own checks further below.
  const FONTS = ['https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*'], MAP_NET = ['https://unpkg.com/*', 'https://tiles.openfreemap.org/*'];
  await send('Network.setBlockedURLs', { urls: [...FONTS, ...MAP_NET] });
  const clockScript = await send('Page.addScriptToEvaluateOnNewDocument', { source: deterministicClock });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  if (visual) {
    for (const [viewport, width, height] of [['desktop', 1440, 1000], ['mobile', 390, 844]]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: viewport === 'mobile' });
      for (const route of ['home', 'explore', 'cafes', 'cafe-A', 'cafe-O', 'about', 'partner', 'staff']) {
        await navigate('#' + route);
        await evaluate(`__advance(); document.getAnimations().forEach(a => { a.pause(); a.currentTime = 1000; });`);
        const snapshot = await evaluate(`({ text: document.body.innerText, overflow: document.documentElement.scrollWidth > innerWidth, elements: [...document.querySelectorAll('body *')].filter(el => !el.closest('svg')).map(el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return { tag: el.tagName, id: el.id, cls: typeof el.className === 'string' ? el.className : '', rect: [r.x,r.y,r.width,r.height].map(n => Math.round(n*100)/100), style: [s.display,s.color,s.backgroundColor,s.fontFamily,s.fontSize,s.padding,s.margin,s.gridTemplateColumns,s.transform] }; }) })`);
        await writeFile(join(output, `${viewport}-${route}.json`), JSON.stringify(snapshot, null, 2));
        const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
        await writeFile(join(output, `${viewport}-${route}.png`), Buffer.from(data, 'base64'));
        console.log(`Captured ${viewport} ${route}${snapshot.overflow ? ' (existing overflow)' : ''}`);
      }
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  }
  await check('home search, map results and cafe navigation', async () => {
    await navigate('#home');
    await input('#hq', 'Кафе A');
    await evaluate(`document.querySelector('#hs').requestSubmit()`);
    await waitFor(`location.hash === '#explore' && !!document.querySelector('.pv')`);
    assert.equal(await evaluate(`document.querySelector('.pv').dataset.id`), 'A');
    await evaluate(`document.querySelector('.pv').dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}))`);
    await waitFor(`location.hash === '#cafe-A' && !!document.querySelector('canvas')`);
  });
  await check('homepage category, feature and additional recommendations synchronize while search stays mounted', async () => {
    await navigate('#home');
    const before = await evaluate(`(() => {
      window.searchElement = document.querySelector('#hq');
      const href = document.querySelector('.dis-details').hash;
      return { href, y: searchElement.getBoundingClientRect().y };
    })()`);
    // Under the search: only the four purposes.
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.dis-chips button')].map(b => b.textContent.trim())`), ['Сурах', 'Ажиллах', 'Найзуудтай', 'Тухтай']);
    assert.equal(await evaluate(`(() => { const buttons = [...document.querySelectorAll('.dis-chips button')]; return buttons.every(b => b.offsetWidth > 0) && new Set(buttons.map(b => b.offsetTop)).size === 1; })()`), true, 'one line');
    assert.equal(await evaluate(`document.querySelectorAll('.dis-near [data-near-purpose]').length`), 0, 'the nearby section has no purpose buttons of its own');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.dis-near [data-near-show]')].map(b => b.textContent.trim())`), ['Сул суудал', 'Wi-Fi', 'Чимээ'], 'only the three map comparisons');
    assert.ok(await evaluate(`document.querySelectorAll('.dis-card').length > 0 && document.querySelectorAll('.dis-card').length <= 4`));
    assert.equal(await evaluate(`document.querySelector('.dis-map').hash`), '#explore');
    assert.match(await evaluate(`document.querySelector('.dis-art img').currentSrc`), /cafe-dessert\.webp$/);
    assert.equal(await evaluate(`document.querySelectorAll('#miniMap,.dis-window .mk').length`), 0);
    assert.equal(await evaluate(`document.querySelectorAll('[data-dis-dot]:not([hidden])').length`), 5);
    // Stories: the arrow shows the next café of the same category; after five cafés the next category follows.
    const story = () => evaluate(`[document.querySelector('[data-dis-dot][aria-current="true"]').dataset.disDot, document.querySelector('.dis-details').hash]`);
    const seen = [await story()];
    for (let n = 0; n < 4; n++) { await click('[data-dis-step="1"]'); seen.push(await story()); }
    assert.deepEqual(seen.map(([category]) => category), ['near', 'near', 'near', 'near', 'near']);
    assert.equal(new Set(seen.map(([, cafe]) => cafe)).size, 5, 'five different cafés, one after another');
    assert.ok(await evaluate(`Number(getComputedStyle(document.querySelector('[data-dis-dot="near"]')).getPropertyValue('--p')) >= 0.8`), 'the category bar fills café by café');
    await click('[data-dis-step="1"]');
    assert.equal(await evaluate(`document.querySelector('[data-dis-dot][aria-current="true"]').dataset.disDot`), 'dessert');
    assert.notEqual((await story())[1], seen[4][1], 'the next category does not repeat the café on screen');
    await click('[data-dis-dot="near"]'); await click('[data-dis-dot="dessert"]');
    assert.equal(await evaluate(`document.querySelector('[data-dis-dot][aria-current="true"]').dataset.disDot`), 'dessert');
    assert.match(await evaluate(`document.querySelector('.dis-feature p').textContent`), /^Жишээ ·/);
    await waitFor(`document.querySelector('.dis-art img').currentSrc.endsWith('/cafe-bakery-desktop.webp') && document.querySelector('.dis-art img').naturalWidth > 0`);
    await click('[data-dis-dot="work"]');
    assert.equal(await evaluate(`document.querySelector('[data-dis-dot][aria-current="true"]').dataset.disDot`), 'work');
    assert.match(await evaluate(`document.querySelector('.dis-copy-panel[data-active] h1').textContent`), /Ажиллахад/);
    assert.ok(await evaluate(`document.querySelector('#hq') === window.searchElement`));
    assert.equal(await evaluate(`window.searchElement.getBoundingClientRect().y`), before.y);
    const grouping = await evaluate(`import('/js/cafes.js').then(m => [...document.querySelectorAll('.dis-details,.dis-card a')].every(a => m.byId(a.hash.slice(6)).tags.includes('Ажиллах')))`);
    assert.equal(grouping, true);
    await click('[data-dis-dot="near"]');
    assert.equal(await evaluate(`document.querySelector('.dis-details').hash`), before.href);
    // Back from the first café of a category goes to the last story of the previous one.
    await click('[data-dis-step="-1"]');
    assert.notEqual(await evaluate(`document.querySelector('[data-dis-dot][aria-current="true"]').dataset.disDot`), 'near');
    await click('[data-dis-step="1"]');
    assert.equal(await evaluate(`document.querySelector('.dis-details').hash`), before.href);
    await click('.dis-details');
    await waitFor(`location.hash === ${JSON.stringify(before.href)} && !!document.querySelector('.cd')`);
  });
  await check('the four purposes under the search filter the stories and the nearby cafés, and toggle off again', async () => {
    await navigate('#home');
    const shown = () => evaluate(`(async () => { const { byId } = await import('/js/cafes.js'); const ids = [...document.querySelectorAll('.dis-details, .dis-card a, .dis-near-cards a[href^="#cafe-"]')].map(a => decodeURIComponent(a.hash.slice(6))); return ids.map(id => byId(id)?.tags || []); })()`);
    await click('[data-dis-purpose="Сурах"]');
    assert.equal(await evaluate(`document.querySelector('[data-dis-purpose="Сурах"]').getAttribute('aria-pressed')`), 'true');
    const study = await shown();
    assert.ok(study.length > 0 && study.every(tags => tags.includes('Сурах')), JSON.stringify(study));
    await click('[data-dis-purpose="Найзуудтай"]');
    assert.ok((await shown()).every(tags => tags.includes('Сурах') && tags.includes('Найзуудтай')));
    await click('[data-dis-purpose="Сурах"]'); await click('[data-dis-purpose="Найзуудтай"]');
    assert.equal(await evaluate(`document.querySelectorAll('.dis-chips [aria-pressed="true"]').length`), 0);
    assert.ok((await shown()).some(tags => !tags.includes('Сурах')), 'all cafés again');
  });
  await check('nearby: Сул суудал, Wi-Fi and Чимээ make the map pins show only that value (Wi-Fi as % of the best, Чимээ as a 1–5 line speaker), and toggle off again', async () => {
    await navigate('#home');
    await evaluate(`document.querySelector('.dis-near').scrollIntoView()`);
    await waitFor(`document.querySelectorAll('.dis-near-map .mk:not(.dim)').length > 0`);
    const visible = selector => evaluate(`[...document.querySelectorAll('.dis-near-map .mk:not(.dim) .mk-pill ${selector}')].some(el => getComputedStyle(el).display !== 'none')`);
    await click('[data-near-show="seats"]');
    assert.equal(await evaluate(`document.querySelector('.dis-near-map').dataset.show`), 'seats');
    assert.equal(await evaluate(`document.querySelector('[data-near-show="seats"]').getAttribute('aria-pressed')`), 'true');
    assert.equal(await visible('.mk-v-seats'), true, 'seat percentage shown');
    assert.equal(await visible('.sg'), false, 'sound hidden');
    assert.equal(await visible('.mk-v-wifi'), false, 'Wi-Fi hidden');
    await click('[data-near-show="wifi"]');
    assert.equal(await evaluate(`document.querySelector('.dis-near-map').dataset.show`), 'wifi');
    assert.equal(await evaluate(`document.querySelectorAll('.dis-near [data-near-show][aria-pressed="true"]').length`), 1, 'one comparison at a time');
    assert.equal(await visible('.mk-v-wifi'), true);
    assert.equal(await visible('.seats'), false);
    // Wi-Fi as numbers: the best of the nearby cafés is 100% and is highlighted.
    const rows = await evaluate(`[...document.querySelectorAll('.dis-near-map .mk:not(.dim)')].map(m => [m.dataset.mk, m.querySelector('.mk-v-wifi').textContent, m.classList.contains('near-best')])`);
    assert.ok(rows.every(([, text]) => /^(\d{1,3}%|—)$/.test(text)), JSON.stringify(rows));
    assert.ok(rows.some(([, text]) => text === '100%'), 'someone has the best Wi-Fi');
    assert.ok(rows.every(([, text, best]) => best === (text === '100%')), 'only the best is highlighted');
    assert.match(await evaluate(`document.querySelector('.dis-near-hint').textContent`), /100%/);
    // Чимээ: only a speaker icon with one to five lines on each pin (the website's levels), and the legend under the buttons.
    await click('[data-near-show="sound"]');
    const pins = await evaluate(`(async () => { const { byId } = await import('/js/cafes.js'); return [...document.querySelectorAll('.dis-near-map .mk:not(.dim)')].map(m => ({ sound: byId(m.dataset.mk).sound, open: byId(m.dataset.mk).open, lines: m.querySelectorAll('.mk-v-sound .snd-arc.on').length, text: m.querySelector('.mk-v-sound').textContent.trim(), shown: [...m.querySelectorAll('.mk-pill > *')].filter(el => getComputedStyle(el).display !== 'none').map(el => el.className.baseVal ?? el.className) })); })()`);
    for (const pin of pins) {
      const expected = !pin.open || !pin.sound ? 0 : pin.sound;
      assert.equal(pin.lines, expected, JSON.stringify(pin));
      const range = ['', '<45 dB', '45–55 dB', '55–65 dB', '65–75 dB', '75+ dB'][expected];
      assert.equal(pin.text, range, 'the icon and the dB of its level beside it (example cafés have no measurement)');
      assert.deepEqual(pin.shown, ['mk-v mk-v-sound'], 'nothing else on the pin');
    }
    assert.equal(await evaluate(`document.querySelectorAll('.dis-near-map .near-best').length`), 0, 'no highlight for sound');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.dis-near-hint .snd-key')].map(k => [k.querySelector('b').textContent, k.querySelector('small').textContent, k.querySelectorAll('.snd-arc.on').length])`),
      [['Нам гүм', '45 dB хүртэл', 1], ['Намуухан', '45–55 dB', 2], ['Яриатай', '55–65 dB', 3], ['Шуугиантай', '65–75 dB', 4], ['Чанга', '75 dB-ээс дээш', 5]]);
    await click('[data-near-show="wifi"]');
    await click('[data-near-show="wifi"]');
    assert.equal(await evaluate(`document.querySelector('.dis-near-map').dataset.show`), '');
    assert.equal(await visible('.sg'), true, 'all values again');
    assert.equal(await evaluate(`document.querySelector('.dis-near-hint').hidden`), true);
    assert.equal(await evaluate(`document.querySelectorAll('.dis-near-map .near-best').length`), 0);
  });
  await check('location banner asks when the home page opens; «Одоо биш» keeps the square, «Байршлаа ашиглах» uses the visitor', async () => {
    await send('Browser.resetPermissions');
    await navigate('#home');
    await waitFor(`!!document.querySelector('body > .loc-ask')`);
    assert.match(await evaluate(`document.querySelector('.loc-ask').innerText`), /Байршил ашиглах/);
    await click('[data-loc-skip]');
    assert.equal(await evaluate(`!!document.querySelector('.loc-ask')`), false, 'banner closed');
    assert.match(await evaluate(`document.querySelector('.dis-near-status').textContent`), /Сүхбаатарын талбайд/);
    assert.equal(await evaluate(`document.querySelector('[data-near-locate]').hidden`), false, 'the visitor can still choose location later');
    await evaluate(`location.hash = '#cafes'`); await waitFor(`!document.querySelector('.dis-near')`);
    await evaluate(`location.hash = '#home'`);
    await waitFor(`!!document.querySelector('.dis-near')`); await delay(200);
    assert.equal(await evaluate(`!!document.querySelector('.loc-ask')`), false, 'not asked twice in one visit');
    await send('Browser.grantPermissions', { origin, permissions: ['geolocation'] });
    await send('Emulation.setGeolocationOverride', { latitude: 47.9213, longitude: 106.9055, accuracy: 20 });
    await click('[data-near-locate]');
    await waitFor(`/^Танд хамгийн ойр/.test(document.querySelector('.dis-near-status [role="status"]').textContent)`);
    assert.equal(await evaluate(`document.querySelector('[data-near-locate]').hidden`), true);
    await navigate('#home');
    await waitFor(`/^Танд хамгийн ойр/.test(document.querySelector('.dis-near-status [role="status"]').textContent)`);
    assert.equal(await evaluate(`!!document.querySelector('.loc-ask')`), false, 'allowed before: no banner');
    await navigate('#about');
    assert.equal(await evaluate(`!!document.querySelector('.loc-ask')`), false, 'the banner belongs to the home page only');
    await send('Browser.resetPermissions');
    await send('Emulation.clearGeolocationOverride');
  });
  await check('card-stack showcase: front + two back cards, thumbnails select entries, unknown live chips stay hidden, live values update in place', async () => {
    await navigate('#home');
    assert.equal(await evaluate(`document.querySelectorAll('.dis-stack .dis-sc-front').length`), 1);
    assert.equal(await evaluate(`document.querySelectorAll('.dis-stack .dis-sc-card-back').length`), 2);
    assert.ok(await evaluate(`document.querySelector('.dis-sc-front').contains(document.querySelector('.dis-art img'))`), '.dis-art img is the front card photo');
    // Thumbnails: one per entry of the cycle; a click selects that entry.
    assert.equal(await evaluate(`document.querySelectorAll('[data-dis-thumb]').length`), 5);
    await click('[data-dis-thumb="work"]');
    assert.equal(await evaluate(`document.querySelector('[data-dis-dot][aria-current="true"]').dataset.disDot`), 'work');
    assert.equal(await evaluate(`document.querySelector('[data-dis-thumb][aria-pressed="true"]').dataset.disThumb`), 'work');
    await click('[data-dis-thumb="near"]');
    // Demo cafés: the pill keeps the ДЕМО label; seat counts are never derived, so that chip stays hidden.
    assert.match(await evaluate(`document.querySelector('[data-dis-live]').textContent`), /^ДЕМО · (Сул|Дунд|Дүүрэн)$/);
    assert.equal(await evaluate(`document.querySelector('[data-dis-chip="seats"]').hidden`), true);
    const id = await evaluate(`decodeURIComponent(document.querySelector('.dis-details').hash.slice(6))`);
    await evaluate(`window.__front = document.querySelector('.dis-sc-card')`);
    await evaluate(`(async () => { const { byId } = await import('/js/cafes.js'); const { platform } = await import('/js/services/platform.js');
      Object.assign(byId(${JSON.stringify(id)}), { sound: 0, wifi: 0, occ: null }); platform.bus.emit('cafe:updated', ${JSON.stringify(id)}); })()`);
    await waitFor(`document.querySelector('[data-dis-chip="noise"]').hidden && document.querySelector('[data-dis-chip="wifi"]').hidden`);
    assert.equal(await evaluate(`document.querySelector('[data-dis-occ]').hidden`), true);
    assert.equal(await evaluate(`document.querySelector('[data-dis-live]').textContent`), 'ДЕМО');
    assert.equal(await evaluate(`window.__front === document.querySelector('.dis-sc-card')`), true, 'updated in place, not rebuilt');
  });
  await check('card-stack showcase keeps the first screen: map banner at 1440×900, whole showcase at 390×844', async () => {
    try {
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await navigate('#home');
      const desktop = await evaluate(`({ banner: document.querySelector('.dis-map').getBoundingClientRect().bottom, hero: document.querySelector('.dis-hero').getBoundingClientRect().height })`);
      assert.ok(desktop.banner <= 900, `map banner bottom ${desktop.banner}`);
      assert.ok(desktop.hero <= 435 + 20, `hero height ${desktop.hero}`);
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await navigate('#home');
      const phone = await evaluate(`(() => { const r = document.querySelector('.dis-showcase').getBoundingClientRect(); const go = document.querySelector('.dis-sc-go').getBoundingClientRect(); const thumbs = document.querySelector('.dis-sc-thumbs').getBoundingClientRect();
        return { bottom: r.bottom, go: go.bottom, thumbs: thumbs.bottom, visibleChips: [...document.querySelectorAll('[data-dis-chip]')].filter(c => c.getClientRects().length).map(c => c.dataset.disChip) }; })()`);
      assert.ok(Math.max(phone.bottom, phone.go, phone.thumbs) <= 844 - 65, JSON.stringify(phone));
      assert.ok(phone.visibleChips.every(chip => chip === 'noise'), 'only the noise chip on phones');
    } finally {
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    }
  });
  await check('search and its controls stay fixed through every desktop category', async () => {
    try {
      for (const width of [1024, 1440, 1760]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height: 929, deviceScaleFactor: 1, mobile: false });
        await navigate('#home');
        const positions = () => evaluate(`[...document.querySelectorAll('.dis-search, .dis-chips')].map(el => el.getBoundingClientRect().top)`);
        const initial = await positions();
        for (const category of ['dessert', 'work', 'promo', 'seats', 'near']) {
          await click(`[data-dis-dot="${category}"]`);
          assert.equal(await evaluate(`document.querySelector('.dis-copy-panel[data-active]').dataset.disCopy`), category);
          assert.deepEqual(await positions(), initial, `${category} at ${width}px`);
        }
      }
    } finally {
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    }
  });
  await check('map discovery link and goal filters retain markers and map fallback', async () => {
    await navigate('#home');
    await click('.dis-map');
    await waitFor(`location.hash === '#explore' && !!document.querySelector('#exMap .mk')`);
    // Goal filtering itself still exists on the map page.
    await navigate('#explore');
    await click('[data-f="purpose"][data-v="Сурах"]');
    assert.equal(await evaluate(`document.querySelectorAll('.mk:not(.dim)').length`), 7);
    // The real map shows every café with its animated pin, on green land.
    assert.equal(await evaluate(`document.querySelectorAll('#exMap .mk').length`), 12);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('#exMap .map-land')).fill`), 'rgb(220, 230, 196)');
  });
  await check('map zoom, wheel, panning, marker selection and Escape', async () => {
    await navigate('#explore');
    const initial = await evaluate(`document.querySelector('.map-inner').style.transform`);
    await click('[data-z="in"]');
    const zoomed = await evaluate(`document.querySelector('.map-inner').style.transform`);
    assert.notEqual(zoomed, initial);
    await evaluate(`(() => { const map=document.querySelector('#exMap'), r=map.getBoundingClientRect(); map.dispatchEvent(new PointerEvent('pointerdown',{clientX:r.left+300,clientY:r.top+300,pointerId:1,bubbles:true})); map.dispatchEvent(new PointerEvent('pointermove',{clientX:r.left+340,clientY:r.top+320,pointerId:1,bubbles:true})); map.dispatchEvent(new PointerEvent('pointerup',{pointerId:1,bubbles:true})); })()`);
    assert.notEqual(await evaluate(`document.querySelector('.map-inner').style.transform`), zoomed);
    const panned = await evaluate(`document.querySelector('.map-inner').style.transform`);
    await evaluate(`document.querySelector('#exMap').dispatchEvent(new WheelEvent('wheel',{deltaY:-100,clientX:800,clientY:400,bubbles:true,cancelable:true}))`);
    assert.notEqual(await evaluate(`document.querySelector('.map-inner').style.transform`), panned);
    await click('[data-z="out"]'); await click('[data-z="me"]');
    await evaluate(`document.querySelector('[data-mk="A"]').dispatchEvent(new PointerEvent('pointerdown',{pointerId:2,bubbles:true}))`);
    await click('[data-mk="A"]');
    assert.equal(await evaluate(`document.querySelector('.pv').dataset.id`), 'A');
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    assert.equal(await evaluate(`!!document.querySelector('.pv')`), false);
  });
  await check('hash navigation and browser back/forward retain existing routes', async () => {
    await navigate('#home'); await click('.nav [data-nav="cafes"]');
    await waitFor(`location.hash === '#cafes' && !!document.querySelector('#cgrid')`);
    await click('.nav [data-nav="explore"]');
    await waitFor(`location.hash === '#explore' && !!document.querySelector('#exMap')`);
    await evaluate(`history.back()`);
    await waitFor(`location.hash === '#cafes' && !!document.querySelector('#cgrid')`);
    await evaluate(`history.forward()`);
    await waitFor(`location.hash === '#explore' && !!document.querySelector('#exMap')`);
  });
  await check('several floor plans: tabs above the plan, only the visible plan runs, one-plan cafés show no tabs', async () => {
    const layout = { version: 2, plans: [
      { id: 'hall-a', name: 'Hall A', floor: 1, order: 0, layout: { preset: 'minimal', overrides: {} } },
      { id: 'hall-b', name: 'Hall B', floor: 1, order: 1, layout: { preset: 'artistic', overrides: {}, items: [{ id: 'wall-1', type: 'wall', x: 400, y: 260, w: 12, h: 300 }] } },
      { id: 'upstairs', name: 'Upstairs', floor: 2, order: 2, layout: { preset: 'minimal', overrides: { door: { side: 'left', at: 120 } }, items: [{ id: 'stairs-1', type: 'stairs', x: 110, y: 200 }] } }
    ] };
    await navigate('#cafe-F');
    assert.equal(await evaluate(`!!document.querySelector('.lp-plans, [data-lp-plan]')`), false, 'a café with one plan has no tabs');
    const open = async () => {
      await navigate('#home');
      await evaluate(`(async () => { const { byId } = await import('/js/cafes.js'); byId('A').visualization = { status: 'ready', layout: ${JSON.stringify(layout)} }; location.hash = '#cafe-A'; })()`);
      await waitFor(`!!document.querySelector('.lp-plans [data-lp-plan]') && !!document.querySelector('#planWrap canvas')`);
      await evaluate(`__advance(5)`);
    };
    await open();
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-lp-plan]')].map(t => t.textContent)`), ['1-р давхар · Hall A', '1-р давхар · Hall B', '2-р давхар · Upstairs']);
    assert.equal(await evaluate(`document.querySelector('[data-lp-plan][aria-selected="true"]').dataset.lpPlan`), 'hall-a');
    assert.match(await evaluate(`document.querySelector('.lp-plans').textContent`), /Нийт кафены хэмжилтээр/);
    // Switching tabs destroys the hidden plan: one canvas, and the frame count does not grow.
    const settle = async () => { await evaluate(`__advance(5)`); await delay(120); await evaluate(`__advance(5)`); return evaluate(`__pendingFrames()`); };
    await evaluate(`window.__cv = document.querySelector('#planWrap canvas')`);
    await click('[data-lp-plan="upstairs"]');
    const frames = await settle();
    assert.equal(await evaluate(`document.querySelectorAll('#planWrap canvas').length`), 1);
    assert.equal(await evaluate(`window.__cv.isConnected`), false, 'the old plan was removed');
    for (const id of ['hall-a', 'hall-b', 'upstairs', 'hall-a', 'upstairs']) await click(`[data-lp-plan="${id}"]`);
    assert.ok(await settle() <= frames, 'no leaked animation frames');
    assert.equal(await evaluate(`document.querySelectorAll('#planWrap canvas').length`), 1);
    assert.equal(await evaluate(`document.querySelector('[data-lp-plan][aria-selected="true"]').dataset.lpPlan`), 'upstairs');
    // Keyboard: arrows move between tabs and wrap around.
    await evaluate(`document.querySelector('[data-lp-plan="upstairs"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
    assert.equal(await evaluate(`document.activeElement.dataset.lpPlan`), 'hall-a');
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
    assert.equal(await evaluate(`document.querySelector('[data-lp-plan][aria-selected="true"]').dataset.lpPlan`), 'hall-b');
    await click('[data-view="table"]'); await click('[data-view="plan"]');
    // The last tab is remembered per café.
    await open();
    assert.equal(await evaluate(`document.querySelector('[data-lp-plan][aria-selected="true"]').dataset.lpPlan`), 'hall-b');
    try {
      for (const width of [320, 390]) {
        await send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
        await delay(150);
        assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), `no page scroll at ${width}`);
        assert.ok(await evaluate(`document.querySelector('.lp-tabs').getBoundingClientRect().right <= innerWidth`), `tabs fit at ${width}`);
      }
    } finally {
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    }
  });
  await check('desktop header stays aligned across navigation routes', async () => {
    const layout = () => evaluate(`[...document.querySelectorAll('.hd, .hd .logo, .hd .nav a, .hd-r')].map(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x, y, width, height];
    })`);
    await navigate('#home');
    const homeLayout = await layout();
    for (const [route, ready] of [['explore', '#exMap'], ['cafes', '#cgrid'], ['about', '.ab-hero'], ['partner', '#pf']]) {
      await click(`.nav [data-nav="${route}"]`);
      await waitFor(`location.hash === '#${route}' && !!document.querySelector(${JSON.stringify(ready)})`);
      assert.deepEqual(await layout(), homeLayout, route);
    }
  });
  await check('recommended café cards fit the reference desktop viewport with complete descriptions', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 1760, height: 929, deviceScaleFactor: 1, mobile: false });
    try {
      await navigate('#home');
      const cards = await evaluate(`[...document.querySelectorAll('.dis-card')].map(card => {
        const text = card.querySelector('.dis-card-detail > span > span');
        return {
          bottom: card.getBoundingClientRect().bottom,
          clipped: text.scrollWidth > text.clientWidth || text.scrollHeight > text.clientHeight,
          href: card.querySelector('a').hash
        };
      })`);
      assert.equal(cards.length, 4);
      for (const card of cards) {
        assert.ok(card.bottom <= 929, JSON.stringify(card));
        assert.equal(card.clipped, false);
        assert.match(card.href, /^#cafe-/);
      }
    } finally {
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    }
  });
  await check('favorites persist across reloads', async () => {
    await navigate('#cafes');
    await evaluate(`localStorage.removeItem('ls_favs')`);
    await navigate('#cafes');
    await click('[data-fav="A"]');
    assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('ls_favs'))`), ['A']);
    await navigate('#cafes');
    assert.equal(await evaluate(`document.querySelector('[data-fav="A"]').getAttribute('aria-pressed')`), 'true');
    await click('#favBtn');
    assert.equal(await evaluate(`document.querySelector('#favPop a').getAttribute('href')`), '#cafe-A');
    await click('[data-fav="A"]');
    assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('ls_favs'))`), []);
  });
  await check('filters, reset, closed cafes and comparison', async () => {
    await navigate('#cafes');
    assert.equal(await evaluate(`document.querySelectorAll('.ccard').length`), 12);
    await input('[data-sound-range]', '1');
    assert.equal(await evaluate(`document.querySelectorAll('.ccard').length`), 2);
    await click('[data-reset]');
    await click('[data-f="purpose"][data-v="Сурах"]');
    assert.equal(await evaluate(`document.querySelectorAll('.ccard').length`), 7);
    await click('[data-f="purpose"][data-v="Ажиллах"]');
    assert.equal(await evaluate(`document.querySelectorAll('.ccard').length`), 4);
    await click('[data-f="wifi"][data-v="great"]');
    assert.equal(await evaluate(`document.querySelectorAll('.ccard').length`), 2);
    await click('[data-f="seats"][data-v="50"]');
    assert.equal(await evaluate(`document.querySelectorAll('.ccard').length`), 2);
    await input('[data-sound-range]', '1');
    assert.equal(await evaluate(`document.querySelectorAll('.ccard').length`), 1);
    await click('[data-reset]');
    await click('[data-f="wifi"][data-v="good"]');
    assert.equal(await evaluate(`document.querySelectorAll('.ccard').length`), 6);
    await click('[data-f="seats"][data-v="50"]');
    assert.equal(await evaluate(`document.querySelectorAll('.ccard').length`), 5);
    await click('[data-reset]');
    await click('[data-f="openOnly"]');
    assert.equal(await evaluate(`document.querySelectorAll('.ccard').length`), 10);
    await click('[data-reset]');
    await input('#q', 'Кафе O');
    assert.equal(await evaluate(`document.querySelector('.ccard').classList.contains('is-closed')`), true);
    await click('[data-reset]');
    await click('[data-cmp="A"]'); await click('[data-cmp="K"]'); await click('#cmpGo');
    assert.equal(await evaluate(`!!document.querySelector('[role="dialog"] .cmp-t')`), true);
    await click('[data-close]');
  });
  await check('cafés page: no «Эрэмбэ» label; ↑↓ reverses the order; names А→Я; free seats from empty to full', async () => {
    await navigate('#cafes');
    assert.doesNotMatch(await evaluate(`document.querySelector('.cf-sort').textContent`), /Эрэмбэ/);
    assert.equal(await evaluate(`document.querySelector('#cfSort').getAttribute('aria-label')`), 'Эрэмбэлэх');
    const names = () => evaluate(`[...document.querySelectorAll('#cgrid .ccard h3')].map(h => h.textContent.trim())`);
    const order = new Intl.Collator('mn', { numeric: true, sensitivity: 'base' });
    const sorted = list => [...list].sort(order.compare);
    await evaluate(`(() => { const s = document.querySelector('#cfSort'); s.value = 'name'; s.dispatchEvent(new Event('change')); })()`);
    const az = await names();
    assert.deepEqual(az, sorted(az), 'А→Я');
    await click('#cfDir');
    assert.equal(await evaluate(`document.querySelector('#cfDir').getAttribute('aria-pressed')`), 'true');
    const za = await names();
    assert.deepEqual(za, sorted(za).reverse(), 'Я→А');
    assert.match(await evaluate(`document.querySelector('#cfCount').textContent`), /Я→А/);
    // Free seats: open cafés from most free to full; the arrows turn it round; closed cafés stay last.
    await evaluate(`(() => { const s = document.querySelector('#cfSort'); s.value = 'seats'; s.dispatchEvent(new Event('change')); })()`);
    assert.equal(await evaluate(`document.querySelector('#cfDir').getAttribute('aria-pressed')`), 'false', 'a new sort starts in its usual order');
    const seats = () => evaluate(`(async () => { const { byId } = await import('/js/cafes.js'); return [...document.querySelectorAll('#cgrid .ccard')].map(card => { const c = byId(decodeURIComponent(card.dataset.href?.slice(6) || card.querySelector('a[href^="#cafe-"]').hash.slice(6))); return c.open ? 100 - c.occ : null; }); })()`);
    const free = await seats(), openFree = free.filter(v => v != null);
    assert.deepEqual(openFree, [...openFree].sort((a, b) => b - a), 'empty → full: ' + free);
    assert.ok(free.indexOf(null) === -1 || free.slice(free.indexOf(null)).every(v => v == null), 'closed cafés last');
    await click('#cfDir');
    const full = (await seats()).filter(v => v != null);
    assert.deepEqual(full, [...full].sort((a, b) => a - b), 'full → empty');
    assert.match(await evaluate(`document.querySelector('#cfCount').textContent`), /· сул суудлаар эрэмбэлсэн$/, 'no «(дүүргээс нь)»');
  });
  await check('comparison: no stars; the recommended café\'s whole column is brighter yellow; phones show icons with words on hover (not on click)', async () => {
    await navigate('#cafes');
    await click('[data-cmp="A"]'); await click('[data-cmp="F"]'); await click('#cmpGo');
    await waitFor(`!!document.querySelector('[role="dialog"] .cmp-t')`);
    assert.equal(await evaluate(`(async () => { const { I } = await import('/js/icons.js'); const star = I.star.match(/ d="([^"]+)"/)[1]; return [...document.querySelectorAll('[role="dialog"] svg path')].filter(p => p.getAttribute('d') === star).length; })()`), 0, 'no star icons');
    assert.equal(await evaluate(`[...document.querySelectorAll('.cmp-t td.best .cv > b')].every(b => getComputedStyle(b, '::after').content === 'none')`), true, 'no ★ after the best values');
    // The whole column of the recommended café, every row, in the same brighter yellow; no box on single values.
    const column = await evaluate(`[...document.querySelectorAll('.cmp-t .rec')].map(td => getComputedStyle(td).backgroundColor)`);
    assert.ok(column.length >= 5 && column.every(colour => colour === 'rgb(255, 235, 184)'), JSON.stringify(column));
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.cmp-rec')).backgroundColor`), 'rgb(255, 235, 184)', 'the banner matches the column');
    assert.equal(await evaluate(`[...document.querySelectorAll('.cmp-t .cv')].every(cv => getComputedStyle(cv).backgroundColor === 'rgba(0, 0, 0, 0)')`), true, 'no highlight on single values');
    await click('[data-close]');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await navigate('#cafes');
    await evaluate(`[...document.querySelectorAll('.cmp-tray [data-cmp]')].forEach(b => b.click())`);
    await click('[data-cmp="A"]'); await click('[data-cmp="F"]'); await click('#cmpGo');
    await waitFor(`!!document.querySelector('[role="dialog"] .cmp-t')`);
    const label = `document.querySelector('.cmp-t tbody .mh')`, tip = () => evaluate(`getComputedStyle(${label}, '::after').opacity`);
    assert.equal(await evaluate(`${label}.querySelector('.mh-t').getBoundingClientRect().width <= 1`), true, 'only the icon on phones');
    assert.equal(await tip(), '0');
    await delay(700);                                     // the sheet has finished opening
    const box = await evaluate(`(() => { const r = ${label}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y }); await delay(250);
    assert.equal(await tip(), '1', 'the words appear on hover');
    assert.equal(await evaluate(`getComputedStyle(${label}, '::after').content`), '"Сул суудал"');
    // A click does not keep it open: once the pointer leaves, the words go away again.
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x + 200, y: box.y + 300 }); await delay(250);
    assert.equal(await tip(), '0', 'not opened by a click');
    await click('[data-close]');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  });
  await check('simulation controls, forecast, table and seat selection', async () => {
    await navigate('#cafe-A');
    await evaluate(`__advance()`);
    const before = await evaluate(`document.querySelector('#freeSub').textContent`);
    await click('#remG'); await evaluate(`__advance(40)`);
    assert.notEqual(await evaluate(`document.querySelector('#freeSub').textContent`), before);
    await click('#addG');
    await evaluate(`__advance(2400)`);
    await click('[data-pz="in"]'); await click('[data-pz="out"]');
    await input('#teSl', '18'); await evaluate(`__advance(300)`);
    assert.equal(await evaluate(`document.querySelector('.pb.sel').dataset.h`), '18');
    await click('[data-view="table"]');
    assert.equal(await evaluate(`document.querySelector('#viewPlan').hidden`), true);
    assert.equal(await evaluate(`!!document.querySelector('#viewTable table')`), true);
    await click('[data-view="plan"]');
    await evaluate(`(() => { const cv=document.querySelector('canvas'), r=cv.getBoundingClientRect(); cv.dispatchEvent(new MouseEvent('click',{clientX:r.left+r.width*205/800,clientY:r.top+r.height*78/520,bubbles:true})); })()`);
    assert.equal(await evaluate(`!!document.querySelector('.seatinfo')`), true);
  });
  await check('sound previews and persisted sound/motion preferences', async () => {
    await navigate('#cafe-A');
    await click('[data-play]');
    assert.equal(await evaluate(`document.querySelector('[data-play]').classList.contains('on')`), true);
    await click('[data-play]');
    assert.equal(await evaluate(`document.querySelector('[data-play]').classList.contains('on')`), false);
    for (let level = 1; level <= 5; level++) {
      await click(`[data-ssl="${level}"]`); await click('[data-play]');
      assert.equal(await evaluate(`document.querySelector('[data-play].on').dataset.play`), String(level));
      await click('[data-play]');
    }
    await click('#sndBtn'); await click('#swSnd'); await click('#swRm');
    assert.equal(await evaluate(`localStorage.getItem('ls_sound')`), 'false');
    assert.equal(await evaluate(`document.documentElement.classList.contains('rm')`), true);
    await navigate('#home');
    assert.equal(await evaluate(`document.querySelector('#sndBtn').getAttribute('aria-pressed')`), 'false');
    assert.equal(await evaluate(`document.documentElement.classList.contains('rm')`), true);
    await evaluate(`localStorage.clear()`);
  });
  await check('partner form validation and demo submission', async () => {
    await navigate('#partner');
    await evaluate(`document.querySelector('#pf').requestSubmit()`);
    // The first step holds the essentials (café name, contact, phone, e-mail, address; hours have defaults).
    assert.equal(await evaluate(`document.querySelectorAll('.fld.err').length`), 5);
    assert.equal(await evaluate(`document.activeElement.id`), 'f1', 'the first error is focused');
    assert.equal(await evaluate(`document.querySelector('#f6').value`), 'Кафе', 'category defaults to Кафе');
    for (const [selector, value] of [['#f1','Cafe'],['#f2','Test'],['#f3','88000000'],['#f4','test@example.com'],['#f8','Seoul street 1'],['#f12','Quiet cafe']]) await input(selector, value);
    // Answers survive moving between steps.
    await click('#pf [data-next]'); await click('#pf [data-prev]');
    assert.equal(await evaluate(`document.querySelector('#f1').value + '|' + document.querySelector('#f8').value`), 'Cafe|Seoul street 1');
    assert.match(await evaluate(`document.querySelector('[data-pf-progress]').textContent`), /Алхам 1\/3/);
    await evaluate(`(() => { const input = document.querySelector('#fPhotos'), dt = new DataTransfer(); for (let i = 0; i < 3; i++) dt.items.add(new File([new Uint8Array([137,80,78,71,13,10,26,10])], 'p' + i + '.png', { type: 'image/png' })); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    assert.equal(await evaluate(`document.querySelectorAll('#phGrid .ph').length`), 3);
    await click('#pf [data-next]');
    await click('#pf [data-next]');
    await evaluate(`document.querySelector('#pf').requestSubmit()`);
    assert.equal(await evaluate(`!!document.querySelector('#pf .done')`), true);
  });
  await check('sockets are not shown anywhere; open/closed is a lit or grey lamp', async () => {
    for (const hash of ['#cafes', '#cafe-A', '#about', '#home']) {
      await navigate(hash);
      if (hash === '#cafe-A') await waitFor(`!!document.querySelector('.cd-pills')`);
      assert.doesNotMatch(await evaluate(`document.body.innerText`), /алгуур/, `${hash} mentions sockets`);
    }
    await navigate('#cafes');
    assert.equal(await evaluate(`Math.max(...[...document.querySelectorAll('.ccard .tiles')].map(t => t.children.length))`), 3);
    assert.equal(await evaluate(`document.querySelectorAll('.ccard .olamp.on').length`), 10);
    assert.equal(await evaluate(`document.querySelectorAll('.ccard.is-closed .olamp.off').length`), 2);
    assert.equal(await evaluate(`document.querySelector('.ccard .olamp').getAttribute('aria-label')`), 'Нээлттэй');
  });

  await check('café detail keeps the complete floor plan and headline metrics in view', async () => {
    try {
      for (const [width, height] of [[1758, 923], [1280, 800], [320, 568], [375, 667], [390, 844], [430, 932], [768, 1024], [1366, 768], [1440, 900], [1920, 1080]]) {
        const mobile = width < 821;
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
        await navigate('#cafe-F');
        await waitFor(`!!document.querySelector('#planWrap canvas') && !!document.querySelector('.cd-menu-row')`);
        const layout = await evaluate(`(() => {
          const el = selector => document.querySelector(selector);
          const rect = selector => el(selector).getBoundingClientRect();
          return { plan: rect('#planWrap canvas').bottom, canvasRight: rect('#planWrap canvas').right,
            metrics: rect('.cd-metrics').bottom, viewport: innerHeight, width: innerWidth, page: document.documentElement.scrollWidth,
            cover: el('.cd-cover img').naturalWidth, scroll: scrollY, controls: getComputedStyle(el('.plan-tools')).display,
            storyRight: rect('.cd-story').right, planLeft: rect('.plan-card').left, tabs: document.querySelectorAll('#tabbar a').length };
        })()`);
        const size = `${width}×${height}: ${JSON.stringify(layout)}`;
        assert.equal(layout.scroll, 0, size);
        assert.ok(layout.metrics <= layout.viewport && layout.page <= layout.width && layout.canvasRight <= layout.width && layout.cover, size);
        if (mobile) {
          assert.equal(layout.tabs, 5, size);
          assert.equal(layout.controls, 'none', size);
        } else {
          assert.ok(layout.plan <= layout.viewport && layout.storyRight < layout.planLeft, size);
        }
        if (process.env.CAPTURE_CAFE_DETAIL && (width === 1440 || width === 390)) {
          const save = async (name, options = {}) => {
            const { data } = await send('Page.captureScreenshot', { format: 'png', ...options });
            await writeFile(join(output, name + '.png'), Buffer.from(data, 'base64'));
          };
          await evaluate(`__advance(); document.getAnimations().forEach(a => { a.pause(); a.currentTime = 1000; });`);
          await save(mobile ? 'mobile-initial' : 'desktop');
          {
            const { cssContentSize } = await send('Page.getLayoutMetrics');
            await save(mobile ? 'mobile-full' : 'desktop-full', { captureBeyondViewport: true, clip: { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 } });
          }
          if (mobile) {
            await evaluate(`document.querySelector('.plan-card').scrollIntoView()`);
            await save('mobile-menu');
            await click('[data-cd-plan-open]');
            await evaluate(`__advance()`);
            await save('mobile-seating-sheet');
            await click('[data-cd-plan-close]');
          }
        }
      }
    } finally {
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    }
  });

  await check('mobile café seating sheet reuses the plan and restores scroll and focus; menu filters inline', async () => {
    try {
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await navigate('#cafe-F');
      await waitFor(`!!document.querySelector('#planWrap canvas') && !!document.querySelector('.cd-menu-row')`);
      const scroll = await evaluate(`(() => {
        window.detailCanvas = document.querySelector('#planWrap canvas');
        window.scrollTo(0, 260);
        return scrollY;
      })()`);
      await evaluate(`__advance(); document.getAnimations().forEach(a => { a.pause(); a.currentTime = 1000; });`);
      await send('Emulation.setTouchEmulationEnabled', { enabled: true });
      const point = await evaluate(`(() => { const {left,top,width,height} = detailCanvas.getBoundingClientRect(); return {x:Math.round(left + width / 2),y:Math.round(top + height / 2)} })()`);
      assert.equal(await evaluate(`document.elementFromPoint(${point.x}, ${point.y})?.classList.contains('cd-plan-tap')`), true);
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await waitFor(`document.querySelector('#cdPlanSheet').open`);
      assert.equal(await evaluate(`document.querySelector('#cdPlanSheet canvas') === detailCanvas && document.activeElement.matches('[data-cd-plan-close]') && document.body.style.position === 'fixed'`), true);
      const initialWidth = await evaluate(`detailCanvas.clientWidth`);
      await click('[data-cd-sheet-view]');
      assert.equal(await evaluate(`!document.querySelector('#cdPlanSheet #viewTable').hidden`), true);
      await click('[data-cd-sheet-view]');
      await click('#cdPlanSheet [data-pz="in"]');
      assert.ok(await evaluate(`detailCanvas.clientWidth`) > initialWidth);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await waitFor(`!document.querySelector('#cdPlanSheet').open && document.querySelector('#viewPlan canvas') === detailCanvas`);
      assert.equal(await evaluate(`scrollY`), scroll);
      assert.equal(await evaluate(`document.activeElement.matches('[data-cd-plan-open]') && !document.body.style.position`), true);
      await click('[data-cd-plan-open]');
      await click('[data-cd-plan-close]');
      await waitFor(`!!document.querySelector('#viewPlan canvas')`);
      await click('[data-menu-cat]:not([data-menu-cat="all"])');
      assert.equal(await evaluate(`document.querySelector('[data-menu-cat]:not([data-menu-cat="all"])').getAttribute('aria-pressed')`), 'true');
      await click('[data-demo-menu-expand]');
      await waitFor(`!!document.querySelector('#cafeMenu .menu-group')`);
      assert.equal(await evaluate(`!!document.querySelector('#goingPanel')`), false);
      assert.equal(await evaluate(`[...document.querySelectorAll('#tabbar a')].map(a => a.textContent.trim()).join('/')`), 'Нүүр/Газрын зураг/Кафенууд/Тухай/Хамтрах');
    } finally {
      await send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    }
  });

  await check('staff page: advice, plan and current state fit the first screen; temporary status below', async () => {
    await navigate('#staff');
    const r = await evaluate(`(() => { const box = s => document.querySelector(s).getBoundingClientRect(); return { h: innerHeight, plan: box('#planWrap').bottom, advice: box('.st-advice').top, adviceBottom: box('.st-advice').bottom, now: box('.st-now').bottom, temp: box('#tsList').top, plan_top: box('#planWrap').top }; })()`);
    assert.ok(r.plan <= r.h && r.now <= r.h && r.adviceBottom <= r.h, JSON.stringify(r));
    assert.ok(r.advice < r.plan_top + 10, 'advice starts at the top');
    assert.ok(r.temp > r.plan, 'temporary status follows below');
  });

  await check('staff controls, FAQ and unknown route fallback', async () => {
    await navigate('#staff'); await click('[data-ts]');
    assert.equal(await evaluate(`document.querySelectorAll('.tstat').length`), 2);
    await click('[data-tsx]'); await click('[data-mus="up"]');
    assert.equal(await evaluate(`document.querySelector('#musV').textContent`), 'Хөгжмийн дуу 60%');
    await navigate('#about'); await click('summary');
    assert.equal(await evaluate(`document.querySelector('details').open`), true);
    await navigate('#missing');
    assert.equal(await evaluate(`!!document.querySelector('.discovery')`), true);
    await navigate('#cafe-missing');
    assert.equal(await evaluate(`!!document.querySelector('.empty')`), true);
  });
  await check('rapid cafe revisits and navigation leave no simulation or UI frames running', async () => {
    await navigate('#about');
    await evaluate(`location.hash = '#cafe-A'`); await delay(30);
    await evaluate(`location.hash = '#cafe-I'`); await delay(30);
    await evaluate(`location.hash = '#cafe-A'`); await delay(500);
    await evaluate(`__advance(60)`);
    assert.equal(await evaluate(`document.querySelectorAll('canvas').length`), 1);
    await evaluate(`location.hash = '#about'`); await delay(80);
    assert.equal(await evaluate(`__pendingFrames()`), 0);
  });
  await check('mobile sheet, filter modal and responsive navigation', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await navigate('#explore');
    assert.notEqual(await evaluate(`getComputedStyle(document.querySelector('#tabbar')).display`), 'none');
    await click('#shHandle');
    assert.equal(await evaluate(`document.querySelector('#exSide').classList.contains('full')`), true);
    await click('#mFilter');
    assert.equal(await evaluate(`!!document.querySelector('[role="dialog"]')`), true);
    await input('#modal [data-sound-range]', '2');
    assert.equal(await evaluate(`document.querySelectorAll('[data-card]').length`), 2);
    await click('#mfApply');
    assert.equal(await evaluate(`!!document.querySelector('[role="dialog"]')`), false);
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await waitFor(`document.querySelectorAll('#exMap .mk').length === 12`);
    assert.equal(await evaluate(`document.querySelectorAll('.mk').length`), 12);
  });

  await check('all nine widths retain the home layout, image and five mobile routes', async () => {
    for (const width of [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: width <= 820 });
      await navigate('#home');
      const info = await evaluate(`(() => {
        const input = document.querySelector('#hq');
        const photo = document.querySelector('.dis-art img');
        const heading = document.querySelector('.dis-desktop-copy h1');
        return { viewport:innerWidth, width:document.documentElement.scrollWidth, picture:photo.complete && photo.naturalWidth > 0,
          input: input.getBoundingClientRect().width, desktopHeading: heading.getClientRects().length > 0,
          controls:[...document.querySelectorAll('#hs .dis-setting')].map(b => b.getBoundingClientRect().width) };
      })()`);
      assert.equal(info.viewport, width, `viewport width ${width}`);
      assert.ok(info.width <= width, `homepage overflow at ${width}: ${info.width}`);
      assert.ok(info.picture);
      assert.ok(info.input >= 105);
      assert.equal(info.desktopHeading, width > 820);
      assert.deepEqual(info.controls, width <= 820 ? [46, 46] : [0, 0]);
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 660, deviceScaleFactor: 1, mobile: true });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await navigate('#home');
    assert.ok(await evaluate(`document.querySelector('.discovery').classList.contains('dis-no-motion')`));
    assert.ok(await evaluate(`document.querySelector('.dis-mobile-heading').getBoundingClientRect().height <= 1`));
    assert.ok(await evaluate(`!!document.querySelector('#hs button[type="submit"] svg circle')`));
    await input('#hq', 'Кафе A');
    await click('#hs button[type="submit"]');
    await waitFor(`location.hash === '#explore' && document.querySelector('.pv')?.dataset.id === 'A'`);
    await navigate('#home');
    assert.equal(await evaluate(`document.querySelectorAll('.dis-search [data-dis-map]').length`), 1);
    const expected = [['#home','Нүүр'], ['#explore','Газрын зураг'], ['#cafes','Кафенууд'], ['#about','Тухай'], ['#partner','Хамтрах']];
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#tabbar a')].map(a=>[a.hash,a.textContent])`), expected);
    for (const [hash] of expected) {
      await click(`#tabbar a[href="${hash}"]`);
      await waitFor(`location.hash === ${JSON.stringify(hash)} && document.querySelector('#tabbar a.on').hash === ${JSON.stringify(hash)}`);
    }
    await send('Emulation.setEmulatedMedia', { features: [] });
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  });

  await check('mobile carousel swipes and keyboard dialogs preserve the page', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 660, deviceScaleFactor: 1, mobile: true });
    await navigate('#home');
    assert.equal(await evaluate(`(() => { const row = document.querySelector('.dis-chips'), buttons = [...row.querySelectorAll('button')]; return buttons.length === 4 && new Set(buttons.map(b => b.offsetTop)).size === 1 && document.documentElement.scrollWidth <= innerWidth; })()`), true, 'four purposes on one line, no page scroll');
    const swiped = await evaluate(`document.querySelector('.dis-details').hash`);
    const y = await evaluate(`Math.round(document.querySelector('.dis-art').getBoundingClientRect().top + 66)`);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 280, y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 160, y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    // A swipe shows the next story: another café of the same category.
    await waitFor(`document.querySelector('.dis-details').hash !== ${JSON.stringify(swiped)} && document.querySelector('[data-dis-dot="near"]').getAttribute('aria-current') === 'true'`);
    const filterOffset = await evaluate(`(() => {
      const button = document.querySelector('#hs .dis-filter').getBoundingClientRect();
      const icon = document.querySelector('#hs .dis-filter svg').getBoundingClientRect();
      return [icon.x + icon.width / 2 - button.x - button.width / 2, icon.y + icon.height / 2 - button.y - button.height / 2];
    })()`);
    assert.deepEqual(filterOffset, [0, 0]);
    await click('[data-dis-filter]');
    await waitFor(`document.activeElement.matches('#modal [data-close]')`);
    assert.equal(await evaluate(`document.querySelector('#modal .mdl').getAttribute('aria-labelledby')`), 'advanced-filters-title');
    await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true }))`);
    assert.ok(await evaluate(`document.activeElement.matches('[data-dis-filter]') && location.hash === '#home'`));
    await input('#hq', 'Кафе A');
    await click('[data-dis-map]');
    await waitFor(`location.hash === '#explore' && document.querySelector('.pv')?.dataset.id === 'A'`);
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  });

  await check('an empty or failed production catalogue never substitutes demo recommendations', async () => {
    const mock = await send('Page.addScriptToEvaluateOnNewDocument', { source: `
      const fetchOriginal = window.fetch;
      window.fetch = (url, options) => {
        const path = new URL(url, location.origin).pathname;
        const json = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), {status, headers:{'Content-Type':'application/json'}}));
        if (path === '/api/v1/health') return json({ ok:true });
        if (path === '/api/v1/config') return json({ stream_enabled:false, poll_interval_sec:3600 });
        if (path === '/api/v1/cafes') {
          return location.hash === '#home-error' ? json({error:'local test'},503) : json({cafes:[]});
        }
        return fetchOriginal(url, options);
      };`
    });
    try {
      await navigate('#home-error');
      assert.equal(await evaluate(`document.querySelectorAll('.dis-card').length`), 0);
      assert.ok(await evaluate(`!!document.querySelector('[data-dis-retry]')`));
      await navigate('#home');
      assert.equal(await evaluate(`document.querySelectorAll('.dis-card').length`), 0);
      assert.match(await evaluate(`document.querySelector('.dis-empty').textContent`), /Тохирох кафе олдсонгүй/);
    } finally { await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: mock.identifier }) }
  });

  await check('public, account and protected entry routes fit every target viewport', async () => {
    const routes = {
      home: '.discovery', explore: '#exMap', cafes: '#cgrid', 'cafe-A': '.cd-summary',
      'cafe-O': '.cd-summary', about: '.ab-hero', partner: '#pf', staff: '#planWrap canvas',
      account: '.gate', owner: '.gate', admin: '.gate'
    };
    const failures = [];
    for (const width of [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: width < 500 ? 660 : 900, deviceScaleFactor: 1, mobile: width <= 820 });
      await navigate('#home');
      for (const [route, selector] of Object.entries(routes)) {
        await evaluate(`location.hash = ${JSON.stringify(route)}`);
        await waitFor(`location.hash.slice(1) === ${JSON.stringify(route)} && !!document.querySelector(${JSON.stringify(selector)})`);
        const layout = await evaluate(`({ width: document.documentElement.scrollWidth, client: document.documentElement.clientWidth,
          tabBottom: Math.round(document.querySelector('#tabbar').getBoundingClientRect().bottom), height: innerHeight })`);
        if (layout.width > width || layout.client !== width || (width <= 820 && layout.tabBottom !== layout.height)) failures.push({ route, width, ...layout });
      }
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    assert.deepEqual(failures, []);
  });

  /* ---------- real map (MapLibre + OpenStreetMap tiles) ---------- */
  await check('blocked map library falls back to the drawn SVG map automatically', async () => {
    await navigate('#explore');
    await waitFor(`document.querySelector('#exMap').dataset.map === 'svg'`);
    assert.equal(await evaluate(`!!document.querySelector('#exMap .map-inner svg.base') && !document.querySelector('#exMap .map-gl')`), true);
    assert.equal(await evaluate(`document.querySelectorAll('#exMap .mk').length`), 12);
  });
  // Network is needed from here on; without it these checks are reported as skipped, not passed.
  // MapLibre needs a real clock and animation frames, so the deterministic clock is removed.
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: clockScript.identifier });
  await send('Network.setBlockedURLs', { urls: FONTS });
  const glReady = async () => {
    for (let n = 0; n < 120; n++) { const m = await evaluate(`document.querySelector('#exMap')?.dataset.map`); if (m === 'gl' || m === 'svg') return m === 'gl'; await delay(125); }
    return false;
  };
  await navigate('#explore');
  if (!await glReady()) console.log('SKIP real map checks: MapLibre or OpenFreeMap tiles were not reachable (the SVG fallback was used)');
  else {
    const M = `document.querySelector('#exMap .map-gl')._lsMap`;
    await check('real map loads with OSM attribution and every café marker at its coordinates', async () => {
      await waitFor(`!!document.querySelector('#exMap canvas.maplibregl-canvas')`);
      assert.match(await evaluate(`document.querySelector('.maplibregl-ctrl-attrib').textContent`), /OpenStreetMap contributors/);
      assert.equal(await evaluate(`document.querySelectorAll('#exMap .ml-mk .mk').length`), 12);
      // Each marker's tip (bottom centre) sits within 2 px of the projected café coordinate.
      const off = await evaluate(`(async () => { const { cafeLngLat } = await import('/js/map-gl.js'); const { getCafes } = await import('/js/cafes.js'); const m = ${M}, box = m.getContainer().getBoundingClientRect(); return Math.max(...getCafes().map(c => { const p = m.project(cafeLngLat(c)), r = document.querySelector('.ml-mk [data-mk="' + c.id + '"]').closest('.ml-mk').getBoundingClientRect(); return Math.hypot(r.left + r.width / 2 - box.left - p.x, r.bottom - box.top - p.y); })); })()`);
      assert.ok(off < 2, `marker offset ${off}px`);
      assert.equal(await evaluate(`${M}.getStyle().layers.find(l => l.id === 'land').paint['background-color']`), '#DCE6C4');
    });
    await check('real map: marker click opens the preview, Escape closes it, demo cafés have no real directions', async () => {
      await click('.ml-mk [data-mk="A"]');
      await waitFor(`document.querySelector('.pv')?.dataset.id === 'A'`);
      assert.equal(await evaluate(`document.querySelector('.ml-mk [data-mk="A"]').classList.contains('sel')`), true);
      assert.equal(await evaluate(`document.querySelector('.pv .pv-dir').disabled`), true);
      assert.match(await evaluate(`document.querySelector('.pv .pv-dir').textContent`), /Чиглэл авах · ДЕМО/);
      await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      assert.equal(await evaluate(`!!document.querySelector('.pv')`), false);
      assert.equal(await evaluate(`document.querySelectorAll('.ml-mk .mk.sel').length`), 0);
    });
    await check('real map: filters dim markers; zoom buttons, wheel and drag move the camera', async () => {
      await click('[data-f="purpose"][data-v="Сурах"]');
      assert.equal(await evaluate(`document.querySelectorAll('.ml-mk .mk:not(.dim)').length`), 7);
      await click('[data-f="purpose"][data-v="Сурах"]');
      assert.equal(await evaluate(`document.querySelectorAll('.ml-mk .mk.dim').length`), 0);
      const z0 = await evaluate(`${M}.getZoom()`);
      await click('.map-ctrl-gl [data-z="in"]'); await delay(450);
      const z1 = await evaluate(`${M}.getZoom()`); assert.ok(z1 > z0 + .5, `zoom in ${z0} → ${z1}`);
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 500, deltaX: 0, deltaY: 300 }); await delay(700);
      const z2 = await evaluate(`${M}.getZoom()`); assert.ok(z2 < z1, `wheel ${z1} → ${z2}`);
      const c0 = await evaluate(`JSON.stringify(${M}.getCenter())`);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 900, y: 450, button: 'left', clickCount: 1 });
      for (let i = 1; i <= 6; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900 - i * 25, y: 450 + i * 10, button: 'left', buttons: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 750, y: 510, button: 'left', clickCount: 1 }); await delay(400);
      assert.notEqual(await evaluate(`JSON.stringify(${M}.getCenter())`), c0);
      assert.equal(await evaluate(`Math.abs(${M}.getBearing())`), 0, 'rotation stays off so north stays up');
    });
    await check('real map: «Миний байршил» shows «Та энд» only after a tap; a refusal shows a Mongolian message', async () => {
      assert.equal(await evaluate(`!!document.querySelector('.ml-you')`), false, 'no location before the tap');
      await send('Browser.grantPermissions', { origin, permissions: ['geolocation'] });
      await send('Emulation.setGeolocationOverride', { latitude: 47.9188, longitude: 106.9176, accuracy: 20 });
      await click('.map-ctrl-gl [data-z="me"]');
      await waitFor(`!!document.querySelector('.ml-you') && document.querySelector('.ml-you').textContent.includes('Та энд')`);
      await delay(800);
      const c = await evaluate(`${M}.getCenter()`);
      assert.ok(Math.abs(c.lat - 47.9188) < .001 && Math.abs(c.lng - 106.9176) < .001, JSON.stringify(c));
      await send('Browser.resetPermissions');
      await send('Emulation.clearGeolocationOverride');
      await send('Emulation.setGeolocationOverride', {});      // position unavailable
      await click('.map-ctrl-gl [data-z="me"]');
      await waitFor(`[...document.querySelectorAll('.toast')].some(t => /Байршил|байршил/.test(t.textContent))`);
      await send('Emulation.clearGeolocationOverride');
    });
    await check('real map: selecting from the list centres the café; mobile preview and sheet still work', async () => {
      await click('[data-card="K"]'); await delay(700);
      assert.equal(await evaluate(`document.querySelector('.pv')?.dataset.id`), 'K');
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await navigate('#explore'); assert.equal(await glReady(), true);
      await click('.ml-mk [data-mk="I"]');
      await waitFor(`document.querySelector('body > .pv')?.dataset.id === 'I'`);
      await click('#shHandle');
      assert.equal(await evaluate(`document.querySelector('#exSide').classList.contains('full')`), true);
      assert.equal(await evaluate(`document.documentElement.scrollWidth > innerWidth`), false);
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    });
    await check('real map: blocked tiles fall back to SVG; navigating away removes the map', async () => {
      await navigate('#about');
      assert.equal(await evaluate(`document.querySelectorAll('.maplibregl-map, .maplibregl-marker, .map-ctrl-gl').length`), 0);
      await send('Network.setBlockedURLs', { urls: [...FONTS, 'https://tiles.openfreemap.org/*'] });
      await navigate('#explore');
      await waitFor(`document.querySelector('#exMap').dataset.map === 'svg'`);
      assert.equal(await evaluate(`document.querySelectorAll('.maplibregl-map').length`), 0);
      assert.equal(await evaluate(`document.querySelectorAll('#exMap .mk').length`), 12);
      await send('Network.setBlockedURLs', { urls: FONTS });
    });
  }
  const errors = events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text);
  // A static host answers the backend probe with 404: that is how the site detects the offline demo mode.
  const badResponses = events.filter(e => e.method === 'Network.responseReceived' && e.params.response.status >= 400 && !new URL(e.params.response.url).pathname.startsWith('/api/')).map(e => ({ url: e.params.response.url.replace(origin, ''), status: e.params.response.status }));
  const networkFailures = events.filter(e => e.method === 'Network.loadingFailed').map(e => ({ error: e.params.errorText, blockedReason: e.params.blockedReason, canceled: e.params.canceled }));
  await check('browser console has no uncaught errors', async () => assert.deepEqual(errors, []));
  await check('all local assets return successful HTTP responses', async () => assert.deepEqual(badResponses.filter(response => response.url.startsWith('/')), []));
  await writeFile(join(output, 'results.json'), JSON.stringify({ checks, failures, measurements, errors, badResponses, networkFailures }, null, 2));
  console.log(`${checks.length} checks passed; ${failures.length} failed. HTTP failures: ${JSON.stringify(badResponses)}`);
} finally { await browser.close(); }
if (failures.length) process.exitCode = 1;
