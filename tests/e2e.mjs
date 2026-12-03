import { hashPassword } from '../server/lib/auth.mjs';
// End-to-end: the real LiveSpace server + a real (headless) browser.
// Guest → favourite → login window → saved; partner application → owner account →
// owner dashboard; admin workflow → device → live JSON measurement → café page updates.
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { delay, root, startBrowser } from './support/browser.mjs';
import { ADMIN, startServer, tinyJpeg } from './support/server.mjs';
import { runSimulator, simulatorOptions } from '../scripts/sensor-simulator.mjs';

const output = join(root, '.artifacts', 'e2e');
await mkdir(output, { recursive: true });
const server = await startServer();
const browser = await startBrowser();
const { send, evaluate, events } = browser;
const origin = server.origin;
const failures = [], passed = [];
const check = async (name, fn) => {
  try { await fn(); passed.push(name); console.log(`PASS ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL ${name}: ${error.stack}`); }
};
async function waitFor(expression, tries = 120) {
  for (let i = 0; i < tries; i++) { if (await evaluate(expression)) return; await delay(50); }
  throw new Error(`Timed out: ${expression}\n${await evaluate('document.body.innerText.slice(0, 400)')}`);
}
const go = async hash => { await evaluate(`location.hash = ${JSON.stringify(hash)}`); await delay(150); };
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const fill = (selector, value) => evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
// Sign out and wait until the header reflects it.
const logout = async () => { await click('#accBtn'); await click('[data-logout]'); await waitFor(`!document.querySelector('#accBtn .acc-dot')`); };
const shot = async name => { await delay(500); const { data } = await send('Page.captureScreenshot', { format: 'png' }); await writeFile(join(output, `${name}.png`), Buffer.from(data, 'base64')); };
const pageFetch = (path, method = 'GET', body) => evaluate(`fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json' }, ${body ? `body: JSON.stringify(${JSON.stringify(body)})` : ''} }).then(r => r.json())`);
async function navigateDocument(method, params = {}) {
  const start = events.length;
  await send(method, params);
  for (let i = 0; i < 200; i++) {
    if (events.slice(start).some(event => event.method === 'Page.loadEventFired')) return;
    await delay(50);
  }
  throw new Error('Document navigation did not finish');
}

try {
  await send('Network.setBlockedURLs', { urls: ['https://fonts.googleapis.com/*', 'https://fonts.gstatic.com/*'] });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await navigateDocument('Page.navigate', { url: origin + '/#home' });
  await waitFor(`document.documentElement?.classList.contains('ls-online') && document.querySelector('#app')?.children.length > 0`);

  async function checkProtectedWidths(selector) {
    for (const width of [320, 375, 390, 430, 768, 1024, 1280, 1440, 1920]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: width <= 430 ? 660 : 900, deviceScaleFactor: 1, mobile: width <= 820 });
      const layout = await evaluate(`({ viewport: innerWidth, content: document.documentElement.scrollWidth })`);
      assert.equal(layout.viewport, width, selector + ' at ' + width);
      assert.ok(layout.content <= width, selector + ' overflows at ' + width);
      assert.ok(await evaluate(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().width > 0`), selector + ' at ' + width);
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  }

  await check('guest explores without an account; real map shows every café', async () => {
    assert.equal(await evaluate(`document.querySelector('#accBtn').hidden`), false);
    await go('#explore');
    await waitFor(`document.querySelectorAll('#exMap .mk').length === 12`);
    await go('#cafe-A');
    await waitFor(`!!document.querySelector('canvas') && !!document.querySelector('#cdFresh')`);
    assert.match(await evaluate(`document.querySelector('#cdFresh').innerText`), /ДЕМО/);
    await waitFor(`!!document.querySelector('#cafeMenu .menu-item')`);
    assert.match(await evaluate(`document.querySelector('#cafeMenu').textContent`), /ДЕМО/);
    assert.match(await evaluate(`document.querySelector('#cafeMenu').textContent`), /Латте/);
  });

  await check('public registration shows the testing notice from the account menu on desktop and mobile', async () => {
    for (const width of [1440, 390, 320]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: width < 821 });
      await click('#accBtn');
      await click('[data-auth="register"]');
      await waitFor(`!!document.querySelector('.auth-unavailable')`);
      assert.match(await evaluate(`document.querySelector('.auth-unavailable').textContent`), /одоогоор бүртгүүлэх боломжгүй/);
      assert.equal(await evaluate(`document.querySelectorAll('#modal form, #modal input').length`), 0);
      assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth`));
      await click('#modal [data-close]');
      await waitFor(`!document.querySelector('.auth-unavailable')`);
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  });

  await check('saving a favourite asks to log in, then saves on the same page', async () => {
    await click('.cd-act [data-fav="A"]');
    await waitFor(`!!document.querySelector('#modal .auth-form')`);
    assert.match(await evaluate(`document.querySelector('#modal').innerText`), /Дуртай кафегаа хадгалахын тулд/);
    await shot('auth-modal');
    await click('[data-auth-mode="register"]');
    await waitFor(`!!document.querySelector('#modal .auth-unavailable')`);
    assert.match(await evaluate(`document.querySelector('#modal').innerText`), /Туршилт явагдаж байгаа тул одоогоор бүртгүүлэх боломжгүй/);
    assert.equal(await evaluate(`document.querySelectorAll('#modal form, #modal input').length`), 0);
    assert.equal(events.filter(e => e.method === 'Network.requestWillBeSent' && e.params.request.url.endsWith('/auth/register')).length, 0);
    // Seed an existing account in the isolated server to exercise login and pending favorites.
    const fixture = await server.client().post('/api/v1/auth/register', { email: 'saraa@example.mn', password: 'correct horse', name: 'Сараа' });
    assert.equal(fixture.status, 201);
    await click('.auth-unavailable [data-auth-mode="login"]');
    await waitFor(`!!document.querySelector('#au-email')`);
    await fill('#au-email', 'saraa@example.mn'); await fill('#au-password', 'correct horse');
    await evaluate(`document.querySelector('#modal form').requestSubmit()`);
    await waitFor(`!document.querySelector('#modal .auth-form') && document.querySelector('.cd-act [data-fav="A"]').getAttribute('aria-pressed') === 'true'`);
    assert.equal(await evaluate(`location.hash`), '#cafe-A', 'stays on the same page');
    assert.deepEqual((await pageFetch('/api/v1/me/favorites')).favorites, ['A']);
    assert.equal(await evaluate(`document.querySelector('#favBtn .cnt')?.textContent`), '1');
  });

  await check('favourites survive a reload and a new login', async () => {
    await navigateDocument('Page.reload');
    await waitFor(`document.documentElement.classList.contains('ls-online') && !!document.querySelector('.cd-act [data-fav="A"]')`);
    await waitFor(`document.querySelector('.cd-act [data-fav="A"]').getAttribute('aria-pressed') === 'true'`);
    await logout();
    await waitFor(`document.querySelector('.cd-act [data-fav="A"]').getAttribute('aria-pressed') === 'false'`);
    await click('#accBtn'); await click('[data-auth="login"]');
    await waitFor(`!!document.querySelector('#modal .auth-form')`);
    await fill('#au-email', 'saraa@example.mn'); await fill('#au-password', 'correct horse');
    await evaluate(`document.querySelector('#modal form').requestSubmit()`);
    await waitFor(`document.querySelector('.cd-act [data-fav="A"]').getAttribute('aria-pressed') === 'true'`);
    await go('#account');
    await waitFor(`document.querySelectorAll('#app .ccard').length === 1`);
    await logout();
  });

  let cafeId;
  await check('partner application with photos → owner account → owner dashboard', async () => {
    await go('#partner');
    await waitFor(`!!document.querySelector('#pf')`);
    for (const [selector, value] of [['#f1', 'Номт кафе'], ['#f2', 'Бат'], ['#f3', '88001234'], ['#f4', 'owner@nomt.mn'], ['#f8', 'Сөүлийн гудамж 5'], ['#f12', 'Номын тавиуртай, чимээгүй кафе'], ['#f11', '28'], ['#f9', '00:00'], ['#f10', '23:59']]) await fill(selector, value); // open all day: the test must not depend on the clock
    await evaluate(`document.querySelector('.pf-purp input[value="Сурах"]').click()`);
    // Real images, decoded and resized by the browser before upload.
    await evaluate(`(async () => { const input = document.querySelector('#fPhotos'), dt = new DataTransfer();
      for (let i = 0; i < 3; i++) { const c = document.createElement('canvas'); c.width = 900; c.height = 600; const x = c.getContext('2d'); x.fillStyle = ['#7B542F', '#FFCF71', '#B6771D'][i]; x.fillRect(0, 0, 900, 600);
        const blob = await new Promise(r => c.toBlob(r, 'image/png')); dt.items.add(new File([blob], 'cafe' + i + '.png', { type: 'image/png' })); }
      input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await waitFor(`document.querySelectorAll('#phGrid .ph').length === 3`);
    await shot('partner-form');
    await click('#pf [data-next]');
    await click('#pf [data-next]');
    await evaluate(`document.querySelector('#pf').requestSubmit()`);
    await waitFor(`!!document.querySelector('#modal .auth-form') && !!document.querySelector('#pf .done')`, 200);
    assert.equal(await evaluate(`document.querySelector('#au-email').value`), 'owner@nomt.mn');
    await shot('owner-signup');
    await fill('#au-name', 'Бат'); await fill('#au-password', 'owner password');
    await evaluate(`document.querySelector('#modal form').requestSubmit()`);
    await waitFor(`location.hash === '#owner' && !!document.querySelector('.own-steps')`, 200);
    const text = await evaluate(`document.querySelector('#app').innerText`);
    assert.match(text, /Таны хүсэлтийг хүлээн авлаа/);
    assert.match(text, /тоо зохиож харуулахгүй/);
    assert.equal(await evaluate(`document.querySelectorAll('.own-photos img').length`), 3);
    await waitFor(`[...document.querySelectorAll('.own-photos img')].every(img => img.complete && img.naturalWidth > 0)`);
    await checkProtectedWidths('.own-head');
    await shot('owner-dashboard-submitted');
    cafeId = (await pageFetch('/api/v1/owner/cafes')).cafes[0].id;
  });

  let token;
  await check('admin dashboard: application, workflow, visualization, device', async () => {
    await logout();
    await go('#admin');
    await waitFor(`!!document.querySelector('[data-gate-login]')`);
    await click('[data-gate-login]');
    await waitFor(`!!document.querySelector('#modal .auth-form')`);
    await fill('#au-email', ADMIN.email); await fill('#au-password', ADMIN.password);
    await evaluate(`document.querySelector('#modal form').requestSubmit()`);
    await waitFor(`!!document.querySelector('.adm-tabs')`);
    await click('[data-tab="applications"]');
    await waitFor(`!!document.querySelector('[data-open-cafe="${cafeId}"]')`);
    await click(`[data-open-cafe="${cafeId}"]`);
    await waitFor(`!!document.querySelector('[data-form="saveStatus"]')`);
    // Status workflow through the form.
    for (const status of ['under_review', 'contacting', 'visualization']) {
      await evaluate(`(() => { const f = document.querySelector('[data-form="saveStatus"]'); f.status.value = '${status}'; f.requestSubmit(); })()`);
      await waitFor(`document.querySelector('.adm-cafe .own-steps .st-on')?.innerText.includes(${JSON.stringify({ under_review: 'Хянаж', contacting: 'холбогдож', visualization: 'Зураглал' }[status])})`);
    }
    await click('[data-suggest]');
    await waitFor(`!!document.querySelector('.adm-suggest') && !!document.querySelector('[data-adm-editor] canvas')`);
    assert.equal(await evaluate(`document.querySelector('[data-le-template].on').dataset.leTemplate`), 'minimal', 'books and quiet → minimal');
    // Layout editor: switch the look, add a single chair and move it with the keyboard.
    await click('[data-le-template="artistic"]');
    await click('[data-le-add="chair"]');
    await evaluate(`document.querySelector('.le-plan').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
    assert.match(await evaluate(`document.querySelector('[data-le-name]').innerText`), /Сандал/);
    await evaluate(`(() => { const f = document.querySelector('[data-form="saveVisualization"]'); f.vstatus.value = 'ready'; f.requestSubmit(); })()`);
    await waitFor(`!document.querySelector('.adm-suggest')`);
    const saved = await evaluate(`fetch('/api/v1/admin/cafes/${cafeId}').then(r => r.json()).then(d => d.cafe.visualization.layout)`);
    assert.equal(saved.preset, 'artistic');
    assert.deepEqual(saved.overrides.chairs, [{ x: 335, y: 290, dir: 'N' }]);
    await evaluate(`(() => { const f = document.querySelector('[data-form="saveInfo"]'); f.lat.value = '47.9135'; f.lng.value = '106.9295'; f.requestSubmit(); })()`);
    await delay(300);
    await evaluate(`(() => { const f = document.querySelector('.adm-wide [data-form="saveDevice"]'); f.id.value = 'sensor_001'; f.label.value = 'Танхимын камер'; f.requestSubmit(); })()`);
    await waitFor(`!!document.querySelector('.adm-token pre')`);
    token = await evaluate(`document.querySelector('.adm-token pre').innerText.trim()`);
    assert.match(token, /^lsd_/);
    await checkProtectedWidths('.adm-cafe');
    await shot('admin-cafe');
    for (const status of ['sensors', 'testing', 'active']) {
      await evaluate(`(() => { const f = document.querySelector('[data-form="saveStatus"]'); f.status.value = '${status}'; f.requestSubmit(); })()`);
      await delay(250);
    }
    await waitFor(`document.querySelector('.adm-cafe .adm-head .badge')?.innerText.includes('Идэвхтэй')`);
  });

  await check('sensor JSON → server → open café page updates live (no reload)', async () => {
    await logout();
    // The public catalogue reloads after the activation event.
    await go('#explore');
    await waitFor(`document.querySelectorAll('#exMap .mk').length === 13`, 200);
    await go(`#cafe-${cafeId}`);
    await waitFor(`!!document.querySelector('#app .card') && document.querySelector('#app').innerText.includes('Нээлттэй · 23:59 хүртэл') && document.querySelector('#app').innerText.includes('Мэдээлэлгүй · Хэмжилт хараахан ирээгүй')`);
    // First measurement: the café opens with real values. The page shows the
    // waiting state, so reload into the live layout once data exists.
    const post = body => fetch(origin + '/api/v1/ingest/measurements', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const reading = (available, occupied, noise, wifi) => ({ schema_version: '1.0', cafe_id: cafeId, device_id: 'sensor_001', timestamp: new Date().toISOString(), measurements: { available_seats: available, occupied_seats: occupied, total_seats: available + occupied, noise_level_db: noise, wifi_quality: wifi, wifi_download_mbps: 72 } });
    assert.equal((await post(reading(20, 8, 42, 88))).status, 202);
    await delay(400);
    await go('#explore'); await go(`#cafe-${cafeId}`);
    await waitFor(`!!document.querySelector('#cdFresh') && document.querySelector('#cdFresh').innerText.includes('ШУУД') && !!document.querySelector('canvas')`, 200);
    await waitFor(`document.querySelector('#freePct').textContent === '71%'`);
    assert.match(await evaluate(`document.querySelector('#freeSub').textContent`), /28-оос 20 сул · мэдрэгч/);
    assert.match(await evaluate(`document.querySelector('.cd-directions a').href`), /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=[\d.,-]+$/);
    await shot('cafe-live-before');
    // Second measurement arrives while the page is open: updated in place via SSE.
    const canvas = await evaluate(`(() => { window.__cv = document.querySelector('canvas'); return true })()`);
    assert.ok(canvas);
    assert.equal((await post(reading(4, 24, 71, 30))).status, 202);
    await waitFor(`document.querySelector('#freePct').textContent === '14%'`, 200);
    assert.equal(await evaluate(`window.__cv === document.querySelector('canvas')`), true, 'the visualization was not rebuilt');
    assert.match(await evaluate(`document.querySelector('#ssBox').innerText`), /71.0 dB SPL/);
    await shot('cafe-live-after');
  });

  await check('the owner sees live measurements and the café visualization', async () => {
    await click('#accBtn'); await click('[data-auth="login"]');
    await waitFor(`!!document.querySelector('#modal .auth-form')`);
    await fill('#au-email', 'owner@nomt.mn'); await fill('#au-password', 'owner password');
    await evaluate(`document.querySelector('#modal form').requestSubmit()`);
    await delay(300);
    await go('#owner');
    await waitFor(`!!document.querySelector('.own-tiles') && !!document.querySelector('.own-plan canvas')`, 200);
    assert.match(await evaluate(`document.querySelector('.own-live').innerText`), /ШУУД/);
    await shot('owner-dashboard-active');
    // Owner UX: summary on the first screen, plain words, active café collapsed to one badge.
    assert.equal(await evaluate(`document.querySelectorAll('.own-sum [data-own-go]').length`), 3);
    assert.ok(await evaluate(`document.querySelector('.own-sum').getBoundingClientRect().bottom <= innerHeight`), 'summary cards are visible without scrolling');
    assert.match(await evaluate(`document.querySelector('.own-sum').innerText`), /Одоо \d+ хүн|Хүний тоо одоогоор алга/);
    assert.equal(await evaluate(`['SIMULATED', 'dBFS', 'Inference'].filter(w => document.querySelector('#app').innerText.includes(w)).join()`), '');
    assert.equal(await evaluate(`!!document.querySelector('.own-active:not([open])') && document.querySelector('.own-active').innerText.includes('Идэвхтэй ✓')`), true);
    // Tabs: the report draws a chart from the history API (or says there is no data), technical details expand.
    await click('[data-own-tab="report"]');
    await waitFor(`!document.querySelector('[data-own-panel="report"]').hidden && document.querySelector('[data-own-panel="today"]').hidden`);
    await waitFor(`!!document.querySelector('.rep-chart, .rep-empty')`, 200);
    await click('[data-own-open="tech"]');
    await waitFor(`!!document.querySelector('.own-tech[open] [data-sensor-history]')`, 200);
    await click('[data-own-tab="orders"]');
    await waitFor(`!document.querySelector('[data-own-panel="orders"]').hidden`);
    // Phone width: the summary still fits the first screen and tab targets are thumb-sized.
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await evaluate(`scrollTo(0, 0)`); await delay(200);
    assert.ok(await evaluate(`document.querySelector('.own-sum').getBoundingClientRect().bottom <= innerHeight`), 'summary fits a phone screen');
    assert.ok(await evaluate(`Math.min(...[...document.querySelectorAll('[data-own-tab]')].map(b => b.getBoundingClientRect().height)) >= 44`), 'tabs are at least 44 px');
    await shot('owner-dashboard-mobile');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await click('[data-own-tab="today"]');
  });

  await check('real camera counts drive the existing canvas through 0 → 5 → 2 → 0 and offline', async () => {
    const admin = server.client(); await admin.post('/api/v1/auth/login', ADMIN);
    await admin.patch('/api/v1/admin/cafes/B', { data_mode: 'live', hours: '00:00–23:59' });
    const registered = await admin.post('/api/v1/admin/devices', { id: 'real_canvas', cafe_id: 'B', kind: 'sensor' });
    // Observe the existing instance without adding a production debugging global.
    await evaluate(`(async () => {
      const { FloorPlan } = await import('/js/simulation/floor-plan.js');
      const original = FloorPlan.prototype.syncTelemetry;
      FloorPlan.prototype.syncTelemetry = function(...args) { window.__realPlan = this; return original.apply(this, args); };
    })()`);
    await go('#cafe-B');
    await evaluate(`window.__realCanvas = null`);
    const ws = new WebSocket(origin.replace('http', 'ws') + '/ws/sensors', { headers: { Authorization: 'Bearer ' + registered.data.token } });
    try {
      await new Promise((resolve, reject) => { ws.on('error', reject); ws.on('message', raw => { if (JSON.parse(raw).type === 'sensor.ready') resolve(); }); });
      for (const count of [0, 5, 2, 0]) {
        ws.send(JSON.stringify({ schemaVersion: 1, type: 'sensor.telemetry', messageId: `canvas_${count}_${Date.now()}`, deviceId: 'real_canvas', locationId: 'B', timestamp: new Date().toISOString(), occupancy: { observedPeople: count }, noise: { calibrated: false }, device: {} }));
        await waitFor(`window.__realPlan?.telemetryControlled && window.__realPlan.observedPeople === ${count} && window.__realPlan.population().active === ${count}`);
        await evaluate(`window.__realCanvas ||= document.querySelector('#planWrap canvas')`);
        assert.equal(await evaluate(`window.__realCanvas === document.querySelector('#planWrap canvas') && window.__realPlan.seats.every(s => window.__realPlan.seatView(s).state === 'unknown') && document.querySelector('#addG').disabled`), true);
        assert.match(await evaluate(`document.querySelector('[data-plan-reliability]').textContent`), /illustrative/);
      }
      const sendNoise = (dbfs, calibrated = false) => {
        const frame = { schemaVersion: 1, type: 'sensor.telemetry', messageId: `noise_${Date.now()}`, deviceId: 'real_canvas', locationId: 'B', timestamp: new Date().toISOString(), occupancy: { observedPeople: 2 }, noise: { dbfs, calibrated, estimatedDbSpl: calibrated ? 55 : null }, device: {} };
        ws.send(JSON.stringify(frame)); return frame;
      };
      sendNoise(-62);
      await waitFor(`document.querySelector('[data-live-dbfs]')?.textContent === '-62.0' && window.__realPlan.population().active === 2`);
      const originalFrame = sendNoise(-24, true);
      await waitFor(`document.querySelector('[data-live-dbfs]')?.textContent === '-24.0' && !!document.querySelector('[data-live-spl]')`);
      assert.match(await evaluate(`document.querySelector('[data-live-spl]').textContent`), /55.0 dB SPL/);
      assert.equal(await evaluate(`document.querySelector('[data-noise-chart]').dataset.samples`), '2');
      await shot('cafe-real-noise');
      // Valid old outbox upload must remain historical; its receipt time is newer.
      ws.send(JSON.stringify({ ...originalFrame, messageId: `old_${Date.now()}`, timestamp: new Date(Date.now() - 60000).toISOString(), occupancy: { observedPeople: 99 }, noise: { dbfs: -95, calibrated: false } }));
      await delay(300);
      assert.equal(await evaluate(`document.querySelector('[data-live-dbfs]').textContent`), '-24.0');
      assert.equal(await evaluate(`window.__realPlan.population().active`), 2);
      sendNoise(null);
      await waitFor(`document.querySelector('[data-live-dbfs]')?.textContent === '—' && window.__realPlan.population().active === 2`);
      assert.match(await evaluate(`document.querySelector('[data-noise-category]').textContent`), /unknown/);
      assert.equal(await evaluate(`document.querySelector('[data-noise-time]').textContent`), '—');
      await evaluate(`import('/js/services/platform.js').then(({ platform }) => { platform.config.sensor_stale_after_sec = .01; })`);
      await waitFor(`window.__realPlan.observedPeople === null && document.querySelector('#publicSensor [data-sensor-status]')?.dataset.sensorStatus === 'stale'`);
      await evaluate(`import('/js/services/platform.js').then(({ platform }) => { platform.config.sensor_stale_after_sec = 30; })`);
      sendNoise(-33);
      await waitFor(`document.querySelector('[data-live-dbfs]')?.textContent === '-33.0' && window.__realPlan.population().active === 2`);
      assert.equal(await evaluate(`window.__realCanvas === document.querySelector('#planWrap canvas')`), true);
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      assert.equal(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), true);
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    } finally { ws.close(); }
    await waitFor(`window.__realPlan?.observedPeople === null && document.querySelector('[data-plan-reliability]').textContent.includes('unknown occupancy')`);
  });

  await check('virtual sensor → WebSocket → SQLite → existing SSE framework → browser', async () => {
    const admin = server.client(); await admin.post('/api/v1/auth/login', ADMIN);
    const registered = await admin.post('/api/v1/admin/devices', { id: 'virtual_browser', cafe_id: cafeId, kind: 'simulator' });
    assert.equal(registered.status, 201);
    await evaluate(`(async () => {
      const { createLiveChannel } = await import('/framework/index.js');
      window.__sensorEvents = [];
      window.__sensorChannel = createLiveChannel({ streamUrl: '/api/v1/stream', events: ['sensor.telemetry'], onMessage: (type, data) => window.__sensorEvents.push(data) });
      window.__sensorChannel.start();
    })()`);
    try {
      await waitFor(`window.__sensorChannel.status === 'live'`);
      const options = simulatorOptions(['--url', origin.replace('http', 'ws') + '/ws/sensors', '--device', 'virtual_browser', '--location', cafeId, '--count', '1', '--people', '11'], { LS_SENSOR_TOKEN: registered.data.token });
      assert.equal((await runSimulator(options, { log: () => {} })).sent, 1);
      await waitFor(`window.__sensorEvents.some(e => e.locationId === ${JSON.stringify(cafeId)})`);
      const event = await evaluate(`window.__sensorEvents[0]`);
      assert.equal(event.occupancy.observedPeople, 11); assert.equal(event.dataSource, 'simulated'); assert.equal(event.device, undefined);
      const row = server.app.deps.db.prepare('SELECT observed_people, data_source FROM measurements WHERE device_id = ?').get('virtual_browser');
      assert.equal(row.observed_people, 11); assert.equal(row.data_source, 'simulated');
    } finally { await evaluate(`window.__sensorChannel.stop()`); }
  });

  await check('public sensor UI updates counts/noise/status without inventing seats or rebuilding canvas', async () => {
    const admin = server.client(); await admin.post('/api/v1/auth/login', ADMIN);
    await admin.patch('/api/v1/admin/cafes/A', { data_mode: 'live', hours: '00:00–23:59' });
    const registered = await admin.post('/api/v1/admin/devices', { id: 'public_demo', cafe_id: 'A', kind: 'simulator' });
    await go('#cafe-A'); await waitFor(`!!document.querySelector('#publicSensor')`);
    const options = simulatorOptions(['--url', origin.replace('http', 'ws') + '/ws/sensors', '--device', 'public_demo', '--location', 'A', '--interval', '1000', '--people', '7'], { LS_SENSOR_TOKEN: registered.data.token });
    const controller = new AbortController();
    const running = runSimulator(options, { signal: controller.signal, log: () => {} }).catch(error => { if (!controller.signal.aborted) throw error; });
    try {
      await waitFor(`document.querySelector('#publicSensor [data-observed-people]')?.textContent === '7' && !!document.querySelector('#planWrap canvas')`);
      assert.match(await evaluate(`document.querySelector('#publicSensor').textContent`), /dBFS/);
      assert.match(await evaluate(`document.querySelector('#publicSensor').textContent`), /SIMULATED/);
      assert.equal(await evaluate(`document.querySelector('#freePct').textContent`), '—');
      assert.match(await evaluate(`document.querySelector('[data-plan-reliability]').textContent`), /simulation/);
      await evaluate(`window.__sensorCanvas = document.querySelector('#planWrap canvas')`);
      options.people = 12;
      await waitFor(`document.querySelector('#publicSensor [data-observed-people]')?.textContent === '12'`);
      assert.equal(await evaluate(`window.__sensorCanvas === document.querySelector('#planWrap canvas')`), true);
      assert.equal(await evaluate(`document.querySelector('#publicSensor [data-sensor-status]').dataset.sensorStatus`), 'online');
      assert.equal(await evaluate(`document.querySelector('#publicSensor [data-device-diagnostics]')`), null);
      // Historical aggregation refreshes independently of responsive live counts.
      await click('#publicSensorHistory [data-history-refresh]');
      await waitFor(`document.querySelector('#publicSensorHistory [data-history-reading]')?.textContent.includes('12')`);
      assert.equal(await evaluate(`document.querySelector('#publicSensorHistory [data-history-source]').value`), 'simulated');
      await evaluate(`(() => { const input = document.querySelector('#publicSensorHistory [data-history-interval]'); input.value = '15'; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await waitFor(`!!document.querySelector('#publicSensorHistory [data-history-bucket]') && !!document.querySelector('.cd-history-bars span')`);
    } finally { controller.abort(); await running; }
    await waitFor(`document.querySelector('#publicSensor [data-sensor-status]')?.dataset.sensorStatus === 'offline'`);
    await go('#admin?tab=devices');
    await logout(); await click('#accBtn'); await click('[data-auth="login"]');
    await waitFor(`!!document.querySelector('#modal .auth-form')`);
    await fill('#au-email', ADMIN.email); await fill('#au-password', ADMIN.password);
    await evaluate(`document.querySelector('#modal form').requestSubmit()`);
    await waitFor(`!!document.querySelector('[data-device-diagnostics="public_demo"]')`);
    assert.match(await evaluate(`document.querySelector('[data-device-diagnostics="public_demo"]').textContent`), /36.5/);
  });

  await check('user management hides administrator controls from regular admins and permits the bound Super Admin', async () => {
    const db=server.app.deps.db, rootPassword='browser-root-test-password';
    db.prepare("INSERT INTO users(id,email,password_hash,name,role,created_at) VALUES('browser-root','temuulenbayarjargal@icloud.com',?,'Root','admin',?)").run(await hashPassword(rootPassword),new Date().toISOString());
    db.prepare('INSERT INTO super_admin_identity(singleton,user_id,bound_at) VALUES(1,?,?)').run('browser-root',new Date().toISOString());
    await go('#admin?tab=users');
    await waitFor(`!!document.querySelector('[data-form="createManagedUser"]') && document.querySelector('.adm-t')?.textContent.includes('Super Admin')`);
    assert.equal(await evaluate(`!!document.querySelector('[data-form="createManagedUser"] option[value="admin"]')`),false);
    assert.equal(await evaluate(`!![...document.querySelectorAll('.adm-t tr')].find(row=>row.textContent.includes('temuulenbayarjargal@icloud.com'))?.querySelector('form')`),false);
    const regularId=db.prepare('SELECT id FROM users WHERE email=?').get(ADMIN.email).id;
    assert.equal(await evaluate(`!!document.querySelector('[data-user-id="${regularId}"]')`),false);
    await evaluate(`import('/js/services/platform.js').then(({ platform })=>platform.session.login({email:'temuulenbayarjargal@icloud.com',password:${JSON.stringify(rootPassword)}}))`);
    await waitFor(`!!document.querySelector('[data-form="createManagedUser"] option[value="admin"]') && !!document.querySelector('[data-user-id="${regularId}"]')`);
    assert.equal(await evaluate(`!!document.querySelector('[data-user-id="browser-root"]')`),false);
    await evaluate(`(() => { const form=document.querySelector('[data-form="createManagedUser"]');form.email.value='browser-created-admin@test.mn';form.name.value='Managed';form.account_role.value='admin';form.password.value='browser-managed-test-password';form.requestSubmit(); })()`);
    await waitFor(`document.querySelector('.adm-t')?.textContent.includes('browser-created-admin@test.mn')`);
    assert.equal(db.prepare('SELECT role FROM users WHERE email=?').get('browser-created-admin@test.mn').role,'admin');
    assert.equal(await evaluate(`document.querySelector('[data-form="createManagedUser"] [name="password"]').value`),'');
  });

  await check('framework DOM layer: patch keeps input, focus, preserved and keyed nodes; components clean up', async () => {
    const result = await evaluate(`(async () => {
      const { patch, Component, mount, html } = await import('/framework/index.js');
      const root = document.createElement('div'); document.body.appendChild(root);
      patch(root, '<input id="t" value="a"><div data-preserve id="p"></div><ul><li data-key="1">1</li><li data-key="2">2</li></ul>');
      const input = root.querySelector('#t'), preserved = root.querySelector('#p'), second = root.querySelector('[data-key="2"]');
      input.focus(); input.value = 'typed'; preserved.appendChild(document.createElement('canvas'));
      patch(root, '<input id="t" value="a" class="x"><div data-preserve id="p" class="changed"></div><ul><li data-key="2">2</li><li data-key="1">1</li><li data-key="3">3</li></ul>');
      const out = { sameInput: root.querySelector('#t') === input, typed: input.value, focus: document.activeElement === input, cls: input.className,
        preservedKept: root.querySelector('#p canvas') !== null && !root.querySelector('#p').classList.contains('changed'), keyedMoved: root.querySelector('ul').firstElementChild === second, count: root.querySelectorAll('li').length };
      let ticks = 0, destroyed = false;
      class Counter extends Component { initialState() { return { n: 0 }; } events() { return { 'click button': () => this.setState({ n: this.state.n + 1 }) }; }
        onMount() { this.interval(() => ticks++, 5); } onDestroy() { destroyed = true; } render() { return html\`<button>\${this.state.n}</button>\`; } }
      const c = mount(Counter, root);
      root.querySelector('button').click(); root.querySelector('button').click(); await Promise.resolve();
      out.clicks = root.querySelector('button').textContent;
      await new Promise(r => setTimeout(r, 30)); c.destroy(); const after = ticks; await new Promise(r => setTimeout(r, 30));
      out.intervalStopped = ticks === after; out.destroyed = destroyed;
      root.querySelector('button').click(); await Promise.resolve(); out.noEventsAfterDestroy = root.querySelector('button').textContent === '2';
      root.remove(); return out; })()`);
    assert.deepEqual(result, { sameInput: true, typed: 'typed', focus: true, cls: 'x', preservedKept: true, keyedMoved: true, count: 3, clicks: '2', intervalStopped: true, destroyed: true, noEventsAfterDestroy: true });
  });

  await check('owner menu writes publish public products, variants and active promotions, then archive', async () => {
    if (await evaluate(`!!document.querySelector('#accBtn .acc-dot')`)) await logout();
    await go('#owner');
    await waitFor(`!!document.querySelector('[data-gate-login]')`);
    await click('[data-gate-login]');
    await fill('#au-email', 'owner@nomt.mn');
    await fill('#au-password', 'owner password');
    await evaluate(`document.querySelector('.auth-form').requestSubmit()`);
    await waitFor(`!!document.querySelector('[data-own-tab="menu"]')`);
    await click('[data-own-tab="menu"]');
    await waitFor(`!!document.querySelector('[data-om-kind="categories"]')`);
    await checkProtectedWidths('.om');
    const menuForm = '[data-om-form]';
    async function submit(fields, checks = []) {
      for (const [name, value] of Object.entries(fields)) await fill(`${menuForm} [name="${name}"]`, value);
      for (const name of checks) await evaluate(`document.querySelector('${menuForm} [name="${name}"]').checked = true`);
      await evaluate(`document.querySelector('${menuForm}').requestSubmit()`);
      await waitFor(`!document.querySelector('${menuForm}') && document.querySelector('.om [role="status"]')?.textContent.includes('хадгалагдлаа')`);
    }
    const ownerBase = '/api/v1/owner/cafes/' + cafeId;
    await click('[data-om-kind="categories"]');
    await waitFor(`!!document.querySelector('[data-om-new]')`);
    await click('[data-om-new]');
    await submit({ name: 'Кофе' }, ['published']);
    const { items: [category] } = await pageFetch(ownerBase + '/menu/categories');
    await click('[data-om-kind="products"]');
    await waitFor(`!!document.querySelector('[data-om-new]')`);
    await click('[data-om-new]');
    await submit({ name: 'Нийтэлсэн латте', category_id: category.id, base_price: '8500' }, ['published', 'featured']);
    let { products: [product] } = await pageFetch('/api/v1/cafes/' + cafeId + '/menu');
    assert.equal(product.name, 'Нийтэлсэн латте');
    await waitFor(`!!document.querySelector('[data-om-edit="${product.id}"]')`);
    await click(`[data-om-edit="${product.id}"]`);
    await submit({ base_price: '9000' });
    ({ products: [product] } = await pageFetch('/api/v1/cafes/' + cafeId + '/menu'));
    assert.equal(product.base_price, 9000);
    // Products are cards with their photo: add one through the owner API and see it on the card.
    const ownerProduct = (await pageFetch(ownerBase + '/menu/products/' + product.id)).item;
    const uploaded = await pageFetch(ownerBase + '/menu/products/' + product.id + '/image', 'PUT', { image: tinyJpeg(), version: ownerProduct.version });
    assert.ok(uploaded.item?.image_ref, JSON.stringify(uploaded));
    await click('[data-om-kind="categories"]'); await waitFor(`!!document.querySelector('.me-list')`);
    await click('[data-om-kind="products"]');
    await waitFor(`!!document.querySelector('.om-grid .om-card img') && document.querySelector('.om-grid .om-card img').naturalWidth > 0`, 200);
    assert.match(await evaluate(`document.querySelector('.om-card').innerText`), /Нийтэлсэн латте[\s\S]*9[,\s ]?000/);
    await evaluate(`document.querySelector('.om-grid').scrollIntoView({ block: 'center' })`);
    await shot('owner-menu-cards');
    await click('[data-om-kind="variants"]');
    await waitFor(`!!document.querySelector('[data-om-new]')`);
    await click('[data-om-new]');
    await submit({ name: 'Том', product_id: product.id, price: '11000' }, ['active']);
    await click('[data-om-kind="promotions"]');
    await waitFor(`!!document.querySelector('[data-om-new]')`);
    await click('[data-om-new]');
    const ub = shift => new Date(Date.now() + (8 + shift) * 3600000).toISOString().slice(0, 16);
    await submit({ name: 'Туршилтын урамшуулал', starts_at: ub(-1), ends_at: ub(1), discount_value: '15' }, ['published']);
    await go('#home');
    await waitFor(`!!document.querySelector('[data-dis-map]')`);
    const target = (await pageFetch('/api/v1/cafes')).cafes.find(c => c.id === cafeId);
    assert.ok(target.district);
    await click('.dis-map');
    await waitFor(`location.hash === '#explore' && !!document.querySelector('[data-search-district]')`);
    await evaluate(`(() => {
      const field = document.querySelector('[data-search-district]');
      field.value = ${JSON.stringify(target.district)};
      field.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await go('#home');
    await waitFor(`!!document.querySelector('[data-dis-dot="promo"]:not([hidden])')`, 200);
    await click('[data-dis-dot="promo"]');
    await waitFor(`document.querySelector('[data-dis-dot="promo"]').getAttribute('aria-current') === 'true'`, 200);
    assert.equal(await evaluate(`document.querySelector('.dis-details').hash`), '#cafe-' + cafeId);
    assert.match(await evaluate(`document.querySelector('.dis-feature p').textContent`), /Туршилтын урамшуулал/);
    await click('.dis-details');
    await waitFor(`document.querySelector('#cafeMenu .pm-item')?.textContent.includes('Нийтэлсэн латте')`);
    await click('#cafeMenu [data-pm-chip="' + category.id + '"]');
    await waitFor(`document.querySelector('#cafeMenu [data-pm-chip="${category.id}"]').getAttribute('aria-pressed') === 'true' && !!document.querySelector('#cafeMenu .pm-item')`);
    assert.match(await evaluate(`document.querySelector('#cafeMenu').textContent`), /Том/);
    await waitFor(`document.querySelector('#cafeMenu').textContent.includes('Туршилтын урамшуулал')`);
    await go('#home');
    await go('#explore');
    await waitFor(`!!document.querySelector('[data-search-district]')`);
    assert.equal(await evaluate(`document.querySelector('[data-search-district]').value`), target.district);
    await go('#owner');
    await waitFor(`!!document.querySelector('[data-om-ask="${product.id}"]')`);
    await click(`[data-om-ask="${product.id}"]`);
    await click(`[data-om-archive="${product.id}"]`);
    await waitFor(`document.querySelector('.om .om-grid')?.textContent.includes('Архивласан')`);
    assert.equal((await pageFetch('/api/v1/cafes/' + cafeId + '/menu')).products.length, 0);
  });

  await check('autoplay advances after seven seconds, pauses on focus inside the showcase and respects reduced motion', async () => {
    await go('#home');
    // The story on screen: its category and its café (autoplay moves café by café).
    const active = () => evaluate(`document.querySelector('[data-dis-dot][aria-current="true"]').dataset.disDot + ' ' + (document.querySelector('.dis-details')?.hash || '')`);
    const start = await active();
    await delay(7300);
    assert.notEqual(await active(), start);
    // Autoplay pauses only while focus is inside the featured-café showcase.
    await evaluate(`document.querySelector('.dis-showcase [data-dis-step="1"]').focus()`);
    const held = await active();
    await delay(7400);
    assert.equal(await active(), held);
    await evaluate(`document.activeElement.blur()`);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await delay(7400);
    assert.equal(await active(), held);
    await send('Emulation.setEmulatedMedia', { features: [] });
  });

  await check('several floor plans: a test café gets Hall A, Hall B and Upstairs in the admin editor; save, reload, export/import, delete; public page and owner dashboard', async () => {
    // Disposable test database only: one seeded café becomes the multi-plan test café.
    const db = server.app.deps.db, id = 'B', session = `import('/js/services/platform.js').then(({ platform }) => platform.session`;
    db.prepare('UPDATE cafes SET name = ? WHERE id = ?').run('Туршилтын кафе (олон зураглал)', id);
    db.prepare("INSERT INTO users(id,email,password_hash,name,role,created_at) VALUES('multi-owner','multi-owner@test.local',?,'Олон зураглал','owner',?)").run(await hashPassword('multi-owner-password'), new Date().toISOString());
    db.prepare("UPDATE cafes SET owner_id = 'multi-owner' WHERE id = ?").run(id);
    const admin = async () => {
      await evaluate(`${session}.logout()).catch(() => {})`); await evaluate(`${session}.login(${JSON.stringify(ADMIN)}))`);
      await go('#home'); await go('#admin?tab=cafes');
      await waitFor(`!!document.querySelector('[data-open-cafe="${id}"]')`); await click(`[data-open-cafe="${id}"]`);
      await waitFor(`!!document.querySelector('[data-lp-tab]') && !!document.querySelector('[data-lp-editor]:not([hidden]) canvas')`);
    };
    const tabs = () => evaluate(`[...document.querySelectorAll('[data-lp-tab]')].map(t => t.textContent)`);
    const visible = selector => `[data-lp-editor]:not([hidden]) ${selector}`;
    const exported = async () => { await click('[data-lp-act="export"]'); return JSON.parse(await evaluate(`document.querySelector('[data-lp-json]').value`)); };
    const items = (layout, plan) => (layout.plans.find(p => p.id === plan).layout.items || []).map(i => i.type);
    const stored = () => evaluate(`fetch('/api/v1/admin/cafes/${id}').then(r => r.json()).then(d => d.cafe.visualization)`);
    const save = async () => {
      const before = JSON.stringify(await stored());
      await evaluate(`(() => { const f = document.querySelector('[data-form="saveVisualization"]'); f.vstatus.value = 'ready'; f.requestSubmit(); })()`);
      for (let i = 0; i < 100 && JSON.stringify(await stored()) === before; i++) await delay(50);
      return (await stored()).layout;
    };
    const addPlan = async (name, floor, start) => {
      await click('[data-lp-act="new"]'); await fill('[data-lp-newname]', name);
      await evaluate(`(() => { document.querySelector('[data-lp-newfloor]').value = '${floor}'; document.querySelector('[data-lp-start]').value = '${start}'; })()`);
      await click('[data-lp-act="create"]');
    };
    await admin();
    // One plan: one tab, no plan settings; the café keeps the old format until a second plan exists.
    assert.deepEqual(await tabs(), ['Үндсэн танхим']);
    assert.equal(await evaluate(`!!document.querySelector('[data-lp-name]')`), false);
    await addPlan('Hall B', 1, 'empty');
    await click(visible('[data-le-item="wall"]'));
    await addPlan('Upstairs', 2, 'minimal');
    await click(visible('[data-le-item="stairs"]'));
    await click('[data-lp-tab="main"]');
    await evaluate(`(() => { const input = document.querySelector('[data-lp-name]'); input.value = 'Hall A'; input.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    assert.deepEqual(await tabs(), ['1-р давхар · Hall A', '1-р давхар · Hall B', '2-р давхар · Upstairs']);
    // Undo/redo and unsaved changes belong to each plan.
    await click('[data-lp-tab="upstairs"]'); await click(visible('[data-le-act="undo"]'));
    let layout = await exported();
    assert.deepEqual(items(layout, 'upstairs'), []); assert.deepEqual(items(layout, 'hall-b'), ['wall']);
    await click(visible('[data-le-act="redo"]'));
    layout = await exported();
    assert.deepEqual(items(layout, 'upstairs'), ['stairs']);
    let saved = await save();
    assert.equal(saved.version, 2);
    assert.deepEqual(saved.plans.map(p => [p.id, p.name, p.floor]), [['main', 'Hall A', 1], ['hall-b', 'Hall B', 1], ['upstairs', 'Upstairs', 2]]);
    assert.deepEqual(items(saved, 'hall-b'), ['wall']); assert.deepEqual(items(saved, 'upstairs'), ['stairs']);
    // Reload, then export → delete → import gives the same plans back.
    await admin();
    assert.deepEqual(await tabs(), ['1-р давхар · Hall A', '1-р давхар · Hall B', '2-р давхар · Upstairs']);
    await evaluate(`document.querySelector('.lp-admin').scrollIntoView()`);
    await shot('multi-plan-admin');
    const all = await exported();
    await evaluate(`window.confirm = () => true`);
    await click('[data-lp-tab="upstairs"]'); await click('[data-lp-act="delete"]');
    assert.equal((await tabs()).length, 2);
    await evaluate(`document.querySelector('[data-lp-json]').value = ${JSON.stringify(JSON.stringify(all))}`); await click('[data-lp-act="import"]');
    assert.deepEqual(await tabs(), ['1-р давхар · Hall A', '1-р давхар · Hall B', '2-р давхар · Upstairs']);
    assert.deepEqual(await exported(), all);
    await click('[data-lp-tab="hall-b"]'); await click('[data-lp-act="left"]');
    assert.deepEqual(await tabs(), ['1-р давхар · Hall B', '1-р давхар · Hall A', '2-р давхар · Upstairs']);
    saved = await save();
    assert.deepEqual(saved.plans.map(p => p.id), ['hall-b', 'main', 'upstairs']);
    // Public page: tabs above the plan, café-level numbers, only the open plan is drawn.
    await evaluate(`${session}.logout())`);
    await navigateDocument('Page.navigate', { url: `${origin}/?plans=1#cafe-${id}` });
    await waitFor(`document.querySelectorAll('.lp-plans [data-lp-plan]').length === 3 && !!document.querySelector('#planWrap canvas')`, 200);
    await click('[data-lp-plan="upstairs"]');
    await waitFor(`document.querySelector('[data-lp-plan="upstairs"]').getAttribute('aria-selected') === 'true'`);
    assert.equal(await evaluate(`document.querySelectorAll('#planWrap canvas').length`), 1);
    await evaluate(`document.querySelector('.plan-card').scrollIntoView()`);
    await shot('multi-plan-public');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await delay(300);
    assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), 'no horizontal scroll at 390 px');
    await evaluate(`document.querySelector('.lp-plans').scrollIntoView({ block: 'center' })`);
    await shot('multi-plan-public-390');
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    // Owner dashboard: the same tabs; switching keeps one canvas.
    await evaluate(`${session}.login({ email: 'multi-owner@test.local', password: 'multi-owner-password' }))`);
    await go('#home'); await go('#owner');
    await waitFor(`!!document.querySelector('[data-own-tab="today"]')`, 200); await click('[data-own-tab="today"]');
    await waitFor(`!!document.querySelector('.own-vis')`, 200);
    await evaluate(`(() => { const d = document.querySelector('details.own-vis'); if (d && !d.open) document.querySelector('[data-own-open="vis"]').click(); })()`);
    await waitFor(`document.querySelectorAll('[data-own-plantabs] [data-lp-plan]').length === 3 && !!document.querySelector('.own-plan canvas')`, 200);
    await click('[data-own-plantabs] [data-lp-plan="main"]');
    await waitFor(`document.querySelector('[data-own-plantabs] [data-lp-plan="main"]').getAttribute('aria-selected') === 'true'`);
    assert.equal(await evaluate(`document.querySelectorAll('.own-plan canvas').length`), 1);
    await evaluate(`document.querySelector('.own-vis').scrollIntoView(); scrollBy(0, -150)`);
    await shot('multi-plan-owner');
    // Back to one plan: deleting plans saves the old one-plan format again.
    await admin();
    await evaluate(`window.confirm = () => true`);
    await click('[data-lp-tab="upstairs"]'); await click('[data-lp-act="delete"]');
    await click('[data-lp-tab="hall-b"]'); await click('[data-lp-act="delete"]');
    assert.deepEqual(await tabs(), ['Hall A']);
    saved = await save();
    assert.equal(saved.version, undefined); assert.equal(saved.preset, 'artistic');
    await evaluate(`${session}.logout())`);
  });

  await check('floor-plan templates: admin creates «Артистик — дулаан», applies it to Hall B of the test café; the public page shows its colours; deleting it leaves the café unchanged', async () => {
    const id = 'B', session = `import('/js/services/platform.js').then(({ platform }) => platform.session`;
    const FLOOR = '#9FD3E8'; // a light blue no built-in template uses
    await evaluate(`${session}.logout()).catch(() => {})`); await evaluate(`${session}.login(${JSON.stringify(ADMIN)}))`);
    // The multi-plan test café (disposable database): Hall A, Hall B and Upstairs.
    const plans = { version: 2, plans: [
      { id: 'hall-a', name: 'Hall A', floor: 1, order: 0, layout: { preset: 'artistic', overrides: {} } },
      { id: 'hall-b', name: 'Hall B', floor: 1, order: 1, layout: { preset: 'minimal', overrides: {} } },
      { id: 'upstairs', name: 'Upstairs', floor: 2, order: 2, layout: { preset: 'minimal', overrides: {} } }] };
    assert.equal((await pageFetch(`/api/v1/admin/cafes/${id}/visualization`, 'PUT', { status: 'ready', layout: plans })).visualization.layout.plans.length, 3);
    // «Загварын сан»: built-ins with live previews, then a new template from Артистик.
    await go('#home'); await go('#admin?tab=templates');
    await waitFor(`document.querySelectorAll('[data-tpl-id]').length >= 2 && document.querySelectorAll('[data-tpl-preview] canvas').length >= 2`, 200);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-tpl-id]')].slice(0, 2).map(c => c.dataset.tplId)`), ['minimal', 'artistic']);
    assert.equal(await evaluate(`!!document.querySelector('[data-tpl-id="minimal"] [data-tpl-act="delete"]')`), false, 'built-ins cannot be deleted');
    await evaluate(`document.querySelector('[data-tpl-newbase]').value = 'artistic'`); await click('[data-tpl-act="new"]');
    await waitFor(`!!document.querySelector('.tpl-edit [data-tpl-canvas] canvas')`, 200);
    await fill('[data-tpl="name"]', 'Артистик — дулаан'); await fill('[data-tpl="id"]', 'artistic-warm');
    await evaluate(`(() => { const s = document.querySelector('[data-tpl="floorStyle"]'); s.value = 'tiles'; s.dispatchEvent(new Event('change', { bubbles: true })); const f = document.querySelector('[data-tpl="floor"]'); f.value = '${FLOOR.toLowerCase()}'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await click('[data-tpl-act="save"]');
    await waitFor(`!!document.querySelector('[data-tpl-id="artistic-warm"] [data-tpl-preview] canvas') && !document.querySelector('.tpl-edit')`, 200);
    await evaluate(`document.querySelector('[data-tpl-id="artistic-warm"]').scrollIntoView({ block: 'center' })`);
    await shot('templates-library');
    const listed = await pageFetch('/api/v1/templates');
    const made = listed.templates.find(t => t.id === 'artistic-warm');
    assert.deepEqual([made.name, made.base, made.look.floorStyle, made.look.floor, made.builtIn], ['Артистик — дулаан', 'artistic', 'tiles', FLOOR, false]);
    // Apply it to Hall B only (colours), save, reload.
    await go('#home'); await go('#admin?tab=cafes');
    await waitFor(`!!document.querySelector('[data-open-cafe="${id}"]')`); await click(`[data-open-cafe="${id}"]`);
    await waitFor(`!!document.querySelector('[data-lp-tab="hall-b"]') && !!document.querySelector('[data-tp-select] option[value="artistic-warm"]')`, 200);
    await click('[data-lp-tab="hall-b"]');
    await evaluate(`(() => { document.querySelector('[data-tp-select]').value = 'artistic-warm'; document.querySelector('[data-tp-mode]').value = 'look'; })()`);
    await click('[data-tp-act="apply"]');
    assert.match(await evaluate(`document.querySelector('[data-tp-msg]').textContent`), /Hall B/);
    await evaluate(`document.querySelector('.lp-admin').scrollIntoView()`);
    await shot('templates-admin-picker');
    const before = JSON.stringify((await pageFetch(`/api/v1/admin/cafes/${id}`)).cafe.visualization);
    await evaluate(`(() => { const f = document.querySelector('[data-form="saveVisualization"]'); f.vstatus.value = 'ready'; f.requestSubmit(); })()`);
    for (let i = 0; i < 100 && JSON.stringify((await pageFetch(`/api/v1/admin/cafes/${id}`)).cafe.visualization) === before; i++) await delay(50);
    const saved = (await pageFetch(`/api/v1/admin/cafes/${id}`)).cafe.visualization.layout;
    const plan = name => saved.plans.find(p => p.id === name).layout;
    assert.deepEqual([plan('hall-b').templateId, plan('hall-b').look.floor, plan('hall-b').preset], ['artistic-warm', FLOOR, 'artistic']);
    assert.equal(plan('hall-a').look, undefined, 'other plans are unchanged'); assert.equal(plan('upstairs').templateId, undefined);
    // Public page: Hall B is drawn with the template's floor colour, Hall A is not.
    await evaluate(`${session}.logout())`);
    await navigateDocument('Page.navigate', { url: `${origin}/?templates=1#cafe-${id}` });
    await waitFor(`document.querySelectorAll('.lp-plans [data-lp-plan]').length === 3 && !!document.querySelector('#planWrap canvas')`, 200);
    const share = `(() => { const cv = document.querySelector('#planWrap canvas'), x = cv.getContext('2d'), d = x.getImageData(0, 0, cv.width, cv.height).data; let n = 0; for (let i = 0; i < d.length; i += 16) if (Math.abs(d[i] - 0x9F) + Math.abs(d[i + 1] - 0xD3) + Math.abs(d[i + 2] - 0xE8) < 12) n++; return n / (d.length / 16); })()`;
    await click('[data-lp-plan="hall-a"]'); await delay(400);
    const hallA = await evaluate(share);
    await click('[data-lp-plan="hall-b"]'); await delay(400);
    const hallB = await evaluate(share);
    assert.ok(hallB > 0.2 && hallA < 0.02, `floor colour share: Hall B ${hallB}, Hall A ${hallA}`);
    await evaluate(`document.querySelector('.plan-card').scrollIntoView()`);
    await shot('templates-public-hall-b');
    // Deleting the template leaves the café as saved.
    await evaluate(`${session}.login(${JSON.stringify(ADMIN)}))`);
    await go('#home'); await go('#admin?tab=templates');
    await waitFor(`!!document.querySelector('[data-tpl-id="artistic-warm"] [data-tpl-act="delete"]')`, 200);
    await evaluate(`window.confirm = () => true`); await click('[data-tpl-id="artistic-warm"] [data-tpl-act="delete"]');
    await waitFor(`!document.querySelector('[data-tpl-id="artistic-warm"]')`);
    assert.equal((await pageFetch('/api/v1/templates')).templates.some(t => t.id === 'artistic-warm'), false);
    assert.deepEqual((await pageFetch(`/api/v1/admin/cafes/${id}`)).cafe.visualization.layout, saved);
    await evaluate(`${session}.logout())`);
  });

  await check('admin registers a café with only its name, then hands it to the owner from the café page', async () => {
    const session = `import('/js/services/platform.js').then(({ platform }) => platform.session`;
    await evaluate(`${session}.logout()).catch(() => {})`); await evaluate(`${session}.login(${JSON.stringify(ADMIN)}))`);
    await go('#home'); await go('#admin?tab=cafes');
    await waitFor(`!!document.querySelector('.adm-new summary')`, 200);
    await click('.adm-new summary');
    await evaluate(`document.querySelector('[data-new-cafe]').requestSubmit()`);
    await waitFor(`!document.querySelector('[data-new-msg]').hidden`);
    assert.match(await evaluate(`document.querySelector('[data-new-msg]').textContent`), /нэр/);
    await fill('[data-new-cafe] [name="name"]', 'Урьдчилан бүртгэсэн кафе');
    await evaluate(`document.querySelector('[data-new-cafe] [name="district"]').value = 'Баянгол'`);
    await evaluate(`document.querySelector('[data-new-cafe]').requestSubmit()`);
    await waitFor(`!!document.querySelector('.adm-cafe') && document.querySelector('.adm-cafe').innerText.includes('Урьдчилан бүртгэсэн кафе')`, 200);
    const created = (await pageFetch('/api/v1/admin/cafes')).cafes.find(c => c.name === 'Урьдчилан бүртгэсэн кафе');
    assert.deepEqual([created.status, created.district, created.owner_email ?? null], ['contacting', 'Баянгол', null]);
    await shot('admin-new-cafe');
    // Later: the existing owner form on the café page.
    await fill('#adm-owner-email', 'owner@nomt.mn');
    await evaluate(`document.querySelector('[data-form="saveOwner"]').requestSubmit()`);
    for (let i = 0; i < 100 && !(await pageFetch(`/api/v1/admin/cafes/${created.id}`)).cafe.owner; i++) await delay(50);
    assert.equal((await pageFetch(`/api/v1/admin/cafes/${created.id}`)).cafe.owner.email, 'owner@nomt.mn');
    await evaluate(`${session}.logout())`);
  });

  await check('browser console has no uncaught errors', async () => {
    const errors = events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text);
    assert.deepEqual(errors, []);
  });
} finally {
  await browser.close();
  await server.stop();
}
console.log(`${passed.length} passed; ${failures.length} failed. Screenshots: ${output}`);
process.exitCode = failures.length ? 1 : 0;
