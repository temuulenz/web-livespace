// Several floor plans in one café (layout `version: 2`, see js/simulation/layout-sanitize.js):
// tabs «1-р давхар · Hall A | 2-р давхар · Upstairs» above the plan on the public café page and
// the owner dashboard. A café with one plan gets no tabs (planTabs returns null), so its page
// is exactly as before.
//
// Only the visible plan is drawn and animated: the page destroys the FloorPlan of the old tab
// and creates one for the new tab (onSelect). Live data stays café-level: the café's observed
// people are not split by guesswork. Inside a plan the illustration uses the café's count
// shared by that plan's seat count (share), and the page says so («Нийт кафены хэмжилтээр»).
import { plansOf, designPlans, planLabel, planInterior } from '../../simulation/plans.js';
import { isMultiPlan } from '../../simulation/layout-sanitize.js';
import { FloorPlan } from '../../simulation/floor-plan.js';
import { sensorState } from '../../live/sensor-state.js';
import { store } from '../../storage.js';
import { escapeHTML } from '../../../framework/index.js';

// Seats each plan offers to walk-in guests, read from the same engine (editor mode: no loop).
function seatCounts(plans, cafe) {
  return plans.map(plan => {
    const fp = new FloorPlan(document.createElement('div'), { id: cafe.id, name: cafe.name, occ: 0 }, { layout: planInterior(plan), editor: true });
    const n = fp.countable(); fp.destroy(); return n;
  });
}

// Split a whole number by weights so the parts add up to it (largest remainder).
function split(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0); if (!sum) return weights.map(() => 0);
  const raw = weights.map(w => total * w / sum), parts = raw.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  for (const i of raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0]).map(([, i]) => i)) { if (left <= 0) break; parts[i]++; left--; }
  return parts;
}

export function planTabs(cafe, { onSelect = () => { } } = {}) {
  if (!cafe) return null;
  // A design file's own halls win, as its single layout does (layouts.js resolveLayout).
  const plans = designPlans(cafe) || (isMultiPlan(cafe.visualization?.layout) ? plansOf(cafe.visualization.layout, cafe) : null);
  if (!plans || plans.length < 2) return null;
  const key = `plan-tab:${cafe.id}`;
  let current = plans.find(p => p.id === store.get(key, null)) || plans[0], seats = null;
  const el = document.createElement('div');
  el.className = 'lp-plans';
  el.innerHTML = `<div class="lp-tabs" role="tablist" aria-label="Кафены зураглалууд">${plans.map(p => `<button type="button" role="tab" class="lp-tab" data-lp-plan="${escapeHTML(p.id)}">${escapeHTML(planLabel(p))}</button>`).join('')}</div>
    <small class="muted lp-note">Нийт кафены хэмжилтээр · зураглал бүрт суудлын тоогоор хуваасан дүрслэл</small>`;
  const tabs = [...el.querySelectorAll('[data-lp-plan]')];
  const paint = () => tabs.forEach(tab => { const on = tab.dataset.lpPlan === current.id; tab.setAttribute('aria-selected', on); tab.tabIndex = on ? 0 : -1; });
  const select = (id, focus) => {
    const plan = plans.find(p => p.id === id); if (!plan) return;
    const tab = tabs.find(t => t.dataset.lpPlan === id);
    if (focus) tab.focus({ preventScroll: true });
    const bar = tab.parentElement; if (tab.offsetLeft < bar.scrollLeft || tab.offsetLeft + tab.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = tab.offsetLeft - 16;
    if (plan === current) return;
    current = plan; store.set(key, plan.id); paint(); onSelect(plan);
  };
  const events = new AbortController();
  el.addEventListener('click', e => { const tab = e.target.closest('[data-lp-plan]'); if (tab) select(tab.dataset.lpPlan); }, { signal: events.signal });
  el.addEventListener('keydown', e => {
    const i = tabs.indexOf(e.target); if (i < 0) return;
    const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key]; if (j === undefined) return;
    e.preventDefault(); select(tabs[(j + tabs.length) % tabs.length].dataset.lpPlan, true);
  }, { signal: events.signal });
  paint();

  return {
    el, plans,
    get plan() { return current; },
    // FloorPlan options for the visible plan.
    options: () => ({ layout: planInterior(current) }),
    // The café record as the visible plan's illustration sees it: the observed people of the
    // whole café, shared by seat count. Everything else (noise, Wi-Fi, freshness) is unchanged.
    share(c) {
      const sensor = c?.live?.sensor, people = sensor?.observedPeople;
      if (!Number.isInteger(people) || people < 0) return c;
      seats ??= seatCounts(plans, cafe);
      const part = split(people, seats)[plans.indexOf(current)];
      return { ...c, live: { ...c.live, sensor: { ...sensor, observedPeople: part } } };
    },
    // The café-level count shown above the tabs, as before.
    cafePeople: (c, staleAfterSec = 30) => sensorState(c, { staleAfterSec })?.observedPeople ?? null,
    destroy() { events.abort(); el.remove(); }
  };
}
