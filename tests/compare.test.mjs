import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relative, soundLevel, soundIcon, soundDbText, SOUND_WORDS, SOUND_DB, SOUND_DB_SHORT } from '../js/features/home/compare.js';
import { noiseLevel } from '../js/live/levels.js';
import { SS } from '../js/cafes.js';

const cafes = [
  { id: 'A', open: true, wifi: 4, sound: 2 },
  { id: 'B', open: true, wifi: 3, sound: 4 },
  { id: 'C', open: true, wifi: 2, sound: 2 },
  { id: 'D', open: true, wifi: 0, sound: 0 },   // not measured
  { id: 'E', open: false, wifi: 4, sound: 1 }   // closed: no current value
];
const texts = map => Object.fromEntries([...map].map(([id, v]) => [id, v.text]));

test('Wi-Fi: the best of the compared cafés is 100%, the others a share of it', () => {
  const result = relative(cafes, 'wifi');
  assert.deepEqual(texts(result), { A: '100%', B: '75%', C: '50%', D: '—', E: '—' });
  assert.deepEqual([...result].filter(([, v]) => v.best).map(([id]) => id), ['A']);
});

test('the Wi-Fi scale follows the cafés being compared, and nothing measured shows only «—»', () => {
  assert.equal(relative([{ id: 'B', open: true, wifi: 3 }, { id: 'C', open: true, wifi: 2 }], 'wifi').get('B').text, '100%');
  assert.deepEqual(texts(relative([{ id: 'D', open: true, wifi: 0 }], 'wifi')), { D: '—' });
  assert.equal(relative([], 'wifi').size, 0);
});

test('Чимээ uses the website\'s five words, and the dB ranges match the levels in js/live/levels.js', () => {
  assert.deepEqual(SOUND_WORDS.slice(1), [1, 2, 3, 4, 5].map(level => SS[level].short));
  // Every range edge: just below and at each limit (45, 55, 65, 75 dB).
  const edges = SOUND_DB.slice(1).map(text => (text.match(/\d+/g) || []).map(Number));
  assert.deepEqual(edges, [[45], [45, 55], [55, 65], [65, 75], [75]]);
  for (const [index, limits] of edges.entries()) {
    const level = index + 1;
    if (level < 5) assert.equal(noiseLevel(limits.at(-1) - 0.1), level, `${SOUND_DB[level]} ends below ${limits.at(-1)}`);
    if (level > 1) assert.equal(noiseLevel(limits[0]), level, `${SOUND_DB[level]} starts at ${limits[0]}`);
  }
  assert.deepEqual([0, 1, 3, 5, 6].map(sound => soundLevel({ open: true, sound })), [0, 1, 3, 5, 0]);
  assert.equal(soundLevel({ open: false, sound: 2 }), 0, 'closed');
});

test('the speaker icon has one strong line per level, and the same five lines for every level', () => {
  for (const level of [0, 1, 2, 3, 4, 5]) {
    const svg = soundIcon(level);
    assert.equal((svg.match(/snd-arc on/g) || []).length, level);
    assert.equal((svg.match(/snd-arc/g) || []).length, 5);
  }
});

test('the dB beside the map icon: a measurement when there is one, never a number from uncalibrated dBFS', () => {
  const now = Date.parse('2026-11-30T12:00:00Z'), ago = sec => new Date(now - sec * 1000).toISOString();
  const sensor = noise => ({ status: 'online', timestamp: ago(5), noise });
  const db = cafe => soundDbText({ open: true, sound: 3, ...cafe }, { now, staleAfterSec: 30 });
  assert.deepEqual(db({}), { text: '55–65 dB', measured: false }, 'example café: the range of its level');
  assert.deepEqual(db({ live: { mode: 'live', updated_at: ago(60), noise_db: 58.4 } }), { text: '58 dB', measured: true }, 'fresh HTTP reading');
  assert.deepEqual(db({ live: { mode: 'live', updated_at: ago(1200), noise_db: 58.4 } }), { text: '55–65 dB', measured: false }, 'an old reading is not shown as a measurement');
  assert.deepEqual(db({ live: { mode: 'live', sensor: sensor({ dbfs: -30, calibrated: true, estimatedDbSpl: 61.2 }) } }), { text: '61 dB', measured: true }, 'calibrated sensor');
  assert.deepEqual(db({ live: { mode: 'live', sensor: sensor({ dbfs: -30, calibrated: false }) } }), { text: '', measured: false }, 'uncalibrated: no dB at all');
  assert.equal(soundDbText({ open: false, sound: 3 }, { now }).text, '', 'closed');
  assert.deepEqual(SOUND_DB_SHORT.slice(1), ['<45 dB', '45–55 dB', '55–65 dB', '65–75 dB', '75+ dB']);
});
