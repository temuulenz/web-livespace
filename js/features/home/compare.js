// «Ойролцоох кафенууд» comparison (nearby.js). No DOM here, so it can be tested in Node.
import { sensorState } from '../../live/sensor-state.js';
// Wi-Fi: a percentage of the best of the cafés being compared, so the best one is 100%.
// Чимээ: the website's five levels as a speaker icon with one to five lines, with their dB ranges.
// Wi-Fi levels are 1–4 and sound levels 1–5 (cafes.js); 0 means not measured. A closed café has
// no current value.
export const SCORE = {
  wifi: cafe => cafe.open && cafe.wifi >= 1 && cafe.wifi <= 4 ? cafe.wifi : null
};
// Each café as a percentage of the best café among those compared: { id → { text, best } }.
export function relative(cafes, key) {
  const scores = cafes.map(cafe => [cafe.id, SCORE[key](cafe)]);
  const top = Math.max(0, ...scores.map(([, score]) => score ?? 0));
  return new Map(scores.map(([id, score]) => [id, score == null || !top
    ? { text: '—', best: false }
    : { text: Math.round(100 * score / top) + '%', best: score === top }]));
}

// Sound: the website's five levels (SS in cafes.js) with their decibel ranges, and a speaker icon
// with one line per level (Нам гүм 1 … Чанга 5).
// The ranges are the limits in js/live/levels.js (NOISE_LIMITS: 45, 55, 65, 75 dB), which is shared
// with the server and is not changed here; tests/compare.test.mjs checks that the two agree.
export const SOUND_WORDS = ['Хэмжилтгүй', 'Нам гүм', 'Намуухан', 'Яриатай', 'Шуугиантай', 'Чанга'];
export const SOUND_DB = ['', '45 dB хүртэл', '45–55 dB', '55–65 dB', '65–75 dB', '75 dB-ээс дээш'];
// Short forms for the map pins.
export const SOUND_DB_SHORT = ['', '<45 dB', '45–55 dB', '55–65 dB', '65–75 dB', '75+ dB'];
export const soundLevel = cafe => cafe.open && cafe.sound >= 1 && cafe.sound <= 5 ? cafe.sound : 0;
// A speaker with `level` lines out of five (the rest are faint, so every icon has the same width).
// Level 0 (not measured or closed): the whole icon is faint.
const ARC_RADII = [4, 6.6, 9.2, 11.8, 14.4], CX = 10.5, CY = 12, SPREAD = 0.82;   // SPREAD: half-angle, radians
const arc = r => {
  const dx = (r * Math.cos(SPREAD)).toFixed(2), dy = (r * Math.sin(SPREAD)).toFixed(2);
  return `M${(CX + +dx).toFixed(2)} ${(CY - dy).toFixed(2)}A${r} ${r} 0 0 1 ${(CX + +dx).toFixed(2)} ${(CY + +dy).toFixed(2)}`;
};
const ARCS = ARC_RADII.map(arc);
export function soundIcon(level, size = 20) {
  return `<svg class="snd-ic snd-${level}" width="${Math.round(size * 30 / 24)}" height="${size}" viewBox="0 0 30 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`
    + `<path class="snd-body" d="M2 9.5h3.5L10 5.5v13l-4.5-4H2z"/>`
    + ARCS.map((d, i) => `<path class="snd-arc${i < level ? ' on' : ''}" d="${d}"/>`).join('') + '</svg>';
}

// A measured sound level in dB SPL, by the same rules as the café page (features/sensors/live-noise.js):
// a calibrated sensor estimate, or a fresh legacy HTTP reading (15 minutes). An uncalibrated sensor
// reports only dBFS, which is not converted to dB (AGENTS.md), so it gives no number.
export function measuredDb(cafe, { now = Date.now(), staleAfterSec = 30 } = {}) {
  if (!cafe.open) return null;
  const sensor = sensorState(cafe, { now, staleAfterSec });
  if (sensor) return sensor.noise.estimatedDbSpl;
  const live = cafe.live;
  return live && !live.stale && now - Date.parse(live.updated_at) <= 900000 && Number.isFinite(live.noise_db) ? live.noise_db : null;
}
// The number beside the speaker icon on the map: a measurement («52 dB»); otherwise, for a café
// without a sensor (example values), the range of its level («45–55 dB»); otherwise nothing.
export function soundDbText(cafe, options) {
  const db = measuredDb(cafe, options), level = soundLevel(cafe);
  if (db != null) return { text: Math.round(db) + ' dB', measured: true };
  if (level && !cafe.live?.sensor) return { text: SOUND_DB_SHORT[level], measured: false };
  return { text: '', measured: false };
}
