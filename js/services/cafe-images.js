// Real café photographs uploaded by the owner (R2: GET /api/v1/cafes/:id/images, cloudflare/cafe-media.mjs).
// Order: the cover image, otherwise the first gallery image, otherwise null so the page shows its
// example photograph (clearly labelled «Жишээ зураг»). Demo cafés, the offline demo and servers
// without R2 (the local Node server answers 404) simply have no photo. Read-only; nothing is stored.
import { platform } from './platform.js';
import { dataModeOf } from '../live/status.js';

const known = new Map();    // café id → url | null
const pending = new Map();  // café id → Promise

// The photo already known for a café (null while unknown or when it has none).
export const cafeImage = id => known.get(id) ?? null;

function load(cafe) {
  if (known.has(cafe.id)) return Promise.resolve(false);
  if (pending.has(cafe.id)) return pending.get(cafe.id);
  const request = platform.api.get(`/cafes/${encodeURIComponent(cafe.id)}/images`, { timeout: 4500, retry: 0 })
    .then(({ images = [] }) => {
      const pick = images.find(i => i.kind === 'cover') || images.filter(i => i.kind === 'gallery').sort((a, b) => (a.position ?? 0) - (b.position ?? 0))[0];
      const url = typeof pick?.url === 'string' && /^\/api\/v1\//.test(pick.url) ? pick.url + (pick.version ? `?v=${encodeURIComponent(pick.version)}` : '') : null;
      known.set(cafe.id, url);
      return Boolean(url);
    })
    .catch(() => { known.set(cafe.id, null); return false; })
    .finally(() => pending.delete(cafe.id));
  pending.set(cafe.id, request);
  return request;
}

// Look up the photos of these cafés; resolves true when at least one new photo was found.
export async function loadCafeImages(cafes) {
  if (!platform.online) return false;
  const real = cafes.filter(c => c && c.id && dataModeOf(c) !== 'demo');
  const found = await Promise.all(real.slice(0, 12).map(load));
  return found.some(Boolean);
}
