import { projectToMap } from '../js/live/levels.js';

const bounds = { lat: [-90, 90], lng: [-180, 180], map_x: [0, 1000], map_y: [0, 680] };
const gps = ['lat', 'lng'];
const svg = ['map_x', 'map_y'];
const valid = (key, value) => Number.isFinite(value) && value >= bounds[key][0] && value <= bounds[key][1];
export const hasGps = row => gps.every(key => valid(key, row[key]));
export function publicGps(row) {
  return hasGps(row) ? { lat: row.lat, lng: row.lng } : { lat: null, lng: null };
}

export function cafeLocation(input, current, fail) {
  const fields = Object.keys(bounds).filter(key => Object.hasOwn(input, key));
  for (const key of fields) {
    if (input[key] !== null && !valid(key, input[key])) fail(422, 'validation_failed', 'Invalid ' + key);
  }
  const changed = fields.filter(key => input[key] !== (current[key] ?? null));
  if (!changed.length) return {};
  const merged = { ...current, ...Object.fromEntries(fields.map(key => [key, input[key]])) };
  for (const pair of [gps, svg]) {
    if (changed.some(key => pair.includes(key)) &&
        !pair.every(key => merged[key] == null) && !pair.every(key => valid(key, merged[key]))) {
      fail(422, 'validation_failed', 'Supply a valid coordinate pair or clear both');
    }
  }
  if (current.id === 'cafe_9f81309be58b4d48' && changed.some(key => gps.includes(key))) {
    fail(422, 'location_protected', 'Sunny Day GPS coordinates are protected');
  }
  const result = Object.fromEntries(changed.map(key => [key, input[key]]));
  if (hasGps(merged)) {
    const { x, y } = projectToMap(merged.lat, merged.lng);
    result.map_x = Math.min(1000, Math.max(0, x));
    result.map_y = Math.min(680, Math.max(0, y));
  } else if (changed.some(key => gps.includes(key)) && !svg.every(key => fields.includes(key))) {
    result.map_x = null;
    result.map_y = null;
  }
  return result;
}

export function requireCafeLocation(row, fail) {
  if (row.data_mode === 'live' && !hasGps(row)) fail(422, 'missing_location', 'Valid latitude and longitude are required for activation');
}
