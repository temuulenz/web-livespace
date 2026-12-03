import { rateLimited } from './core.mjs';

const minute = 60_000, hour = 60 * minute, day = 24 * hour;
const applicationPolicies = {
  catalogue: { window: minute, requests: 32, concurrent: 2, dailyReads: 1_250_000 },
  detail: { window: minute, requests: 120, concurrent: 8, dailyReads: 250_000 },
  publicHistory: { window: minute, requests: 20, concurrent: 3, dailyReads: 500_000 },
  privateHistory: { window: minute, requests: 45, concurrent: 4, dailyReads: 600_000 },
  overview: { window: minute, requests: 4, concurrent: 1, dailyReads: 1_000_000 },
  ready: { window: minute, requests: 60, concurrent: 2 },
  applications: { window: hour, requests: 20, concurrent: 2, dailyRequests: 80 }
};

// One instance belongs to the existing application Durable Object. These are
// in-memory admission controls, independent of provider billing and D1 state.
export function createQuotaAdmission({ clock = Date.now, policies = applicationPolicies } = {}) {
  const counters = new Map();
  return async function admit(name, work) {
    const policy = policies[name];
    let state = counters.get(name);
    if (!state) {
      state = { active: 0 };
      counters.set(name, state);
    }
    const now = clock(), dayStart = Math.floor(now / day) * day;
    if (state.day?.start !== dayStart) state.day = { start: dayStart, reads: 0, requests: 0 };
    const daily = state.day;
    if (!state.window || state.window.until <= now) state.window = { until: now + policy.window, requests: 0 };
    if (daily.reads >= (policy.dailyReads ?? Infinity) || daily.requests >= (policy.dailyRequests ?? Infinity)) {
      rateLimited(Math.ceil((dayStart + day - now) / 1000));
    }
    if (state.window.requests >= policy.requests) rateLimited(Math.ceil((state.window.until - now) / 1000));
    if (state.active >= policy.concurrent) rateLimited(1);
    state.active++;
    state.window.requests++;
    daily.requests++;
    try {
      return await work(rows => { daily.reads += rows; });
    } finally {
      state.active--;
    }
  };
}

// Selected read-only queries keep the normal D1 instrumentation and add no
// storage operations. Scope accounting to this request, even when I/O overlaps.
export function meterReads(db, observe) {
  return {
    prepare(sql) {
      return {
        bind(...parameters) {
          return {
            async all() {
              const result = await db.prepare(sql).bind(...parameters).all();
              observe(result.meta?.rows_read ?? 0);
              return result;
            }
          };
        }
      };
    }
  };
}
