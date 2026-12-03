import { fail } from './core.mjs';

const TIME_ZONE = 'Asia/Ulaanbaatar';
const DAY = 1440;
const WEEK = DAY * 7;
const MAX_OVERRIDE_SECONDS = 86400;
const localClock = new Intl.DateTimeFormat('en-GB', {
 timeZone: TIME_ZONE, weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
 hourCycle: 'h23'
});
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const minuteOfDay = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const timePattern = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const idPattern = /^[A-Za-z0-9_.:-]{1,64}$/;
export const emptySchedule = { timeZone: TIME_ZONE, windows: [] };

function fields(value, allowed) {
 if (!value || typeof value !== 'object' || Array.isArray(value) ||
     Object.keys(value).some(key => !allowed.includes(key))) {
  fail(422, 'invalid_control', 'Expected an object with supported fields');
 }
}

function intervals(schedule) {
 return schedule.windows.flatMap(({days, start, end}) => days.map(day => {
  const from = (day - 1) * DAY + minuteOfDay(start);
  const to = (day - 1) * DAY + minuteOfDay(end) + (end < start ? DAY : 0);
  return [from, to];
 })).flatMap(([start, end]) => end > WEEK ? [[start, WEEK], [0, end - WEEK]] : [[start, end]])
  .filter(([start, end]) => start < end)
  .sort((a, b) => a[0] - b[0]);
}

export function validateSchedule(schedule) {
 fields(schedule, ['timeZone', 'windows']);
 if (schedule.timeZone !== TIME_ZONE || !Array.isArray(schedule.windows) || schedule.windows.length > 14) {
  fail(422, 'invalid_schedule', 'Use Asia/Ulaanbaatar and up to 14 weekly windows');
 }
 const windows = schedule.windows.map(window => {
  fields(window, ['days', 'start', 'end']);
  const {days, start, end} = window;
  if (!Array.isArray(days) || !days.length || days.length > 7 || new Set(days).size !== days.length ||
      days.some(day => !Number.isInteger(day) || day < 1 || day > 7) ||
      typeof start !== 'string' || typeof end !== 'string' ||
      !timePattern.test(start) || !timePattern.test(end) || start === end) {
   fail(422, 'invalid_schedule', 'Use unique ISO weekdays and nonempty HH:mm windows');
  }
  return {days: [...days].sort((a, b) => a - b), start, end};
 });
 const normalized = {timeZone: TIME_ZONE, windows};
 const sorted = intervals(normalized);
 if (sorted.some(([start], index) => index && sorted[index - 1][1] > start)) {
  fail(422, 'invalid_schedule', 'Weekly windows overlap');
 }
 return normalized;
}

export function validateControlRequest(input) {
 fields(input, ['action', 'expectedGeneration', 'expectedRevision', 'idempotencyKey', 'schedule', 'durationSeconds']);
 const {action, expectedGeneration, expectedRevision, idempotencyKey} = input;
 if (!['START', 'STOP', 'RESUME_SCHEDULE', 'SET_SCHEDULE'].includes(action) ||
     typeof expectedGeneration !== 'string' || !/^[a-f0-9]{32}$/.test(expectedGeneration) ||
     !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision === Number.MAX_SAFE_INTEGER ||
     typeof idempotencyKey !== 'string' || !idPattern.test(idempotencyKey)) {
  fail(422, 'invalid_control', 'Action, expected generation and revision, and idempotency key are required');
 }
 const normalized = {action, expectedGeneration, expectedRevision, idempotencyKey};
 if (action === 'SET_SCHEDULE') normalized.schedule = validateSchedule(input.schedule);
 else if ('schedule' in input) fail(422, 'invalid_control', 'Only SET_SCHEDULE accepts a schedule');
 if ('durationSeconds' in input) {
  if (!['START', 'STOP'].includes(action) || !Number.isInteger(input.durationSeconds) ||
      input.durationSeconds < 1 || input.durationSeconds > MAX_OVERRIDE_SECONDS) {
   fail(422, 'invalid_control', 'START and STOP durations must be between 1 and 86400 seconds');
  }
  normalized.durationSeconds = input.durationSeconds;
 }
 return normalized;
}

function localWeekMinute(time) {
 const parts = Object.fromEntries(localClock.formatToParts(time).map(({type, value}) => [type, value]));
 return (weekdays.indexOf(parts.weekday) * DAY) + Number(parts.hour) * 60 + Number(parts.minute) +
  (Number(parts.second) + time % 1000 / 1000) / 60;
}

export function activeOverride(override, time) {
 return override && Date.parse(override.expiresAt) > time ? override : null;
}

export function targetMode(schedule, override, time) {
 const manual = activeOverride(override, time);
 if (manual) return manual.mode;
 const minute = localWeekMinute(time);
 return intervals(schedule).some(([start, end]) => start <= minute && minute < end) ? 'ACTIVE' : 'STANDBY';
}

export function nextPolicy(current, request, time) {
 const schedule = request.schedule ?? current.schedule;
 let override = activeOverride(current.override, time);
 if (request.action === 'RESUME_SCHEDULE') override = null;
 if (request.action === 'START' || request.action === 'STOP') {
  const local = localWeekMinute(time);
  const sorted = intervals(schedule);
  // Adjacent windows have no effective mode transition, including at the week boundary.
  const changes = new Map();
  for (const [start, end] of sorted) {
   changes.set(start, (changes.get(start) ?? 0) + 1);
   const boundary = end % WEEK;
   changes.set(boundary, (changes.get(boundary) ?? 0) - 1);
  }
  const upcoming = [...changes].filter(([, delta]) => delta !== 0)
   .map(([boundary]) => (boundary - local + WEEK) % WEEK).filter(distance => distance > 0);
  const seconds = request.durationSeconds ?? (upcoming.length ? Math.min(...upcoming) * 60 : MAX_OVERRIDE_SECONDS);
  const expiresAt = new Date(time + Math.max(1, Math.round(Math.min(seconds, MAX_OVERRIDE_SECONDS) * 1000))).toISOString();
  override = {mode: request.action === 'START' ? 'ACTIVE' : 'STANDBY', expiresAt};
 }
 return {schedule, override};
}

const reasons = new Set([
 'manual_override', 'schedule', 'local_stop', 'permission_denied', 'foreground_required',
 'capture_failed', 'clock_untrusted', 'microphone_unavailable'
]);

export function validateReport(input) {
 fields(input, ['type', 'controlVersion', 'generation', 'revision', 'commandId', 'sequence', 'status', 'actualMode', 'reason']);
 const {type, controlVersion, generation, revision, commandId, sequence, status, actualMode, reason} = input;
 if (type !== 'sensor.control.report' || controlVersion !== 1 || typeof generation !== 'string' ||
     !/^[a-f0-9]{32}$/.test(generation) || !Number.isSafeInteger(revision) || revision < 0 ||
     (revision === 0 ? commandId !== null : typeof commandId !== 'string' || !idPattern.test(commandId)) ||
     !Number.isSafeInteger(sequence) || sequence < 1 ||
     !['stored', 'applied', 'blocked', 'observed'].includes(status) ||
     (status === 'stored' ? ('actualMode' in input || 'reason' in input) :
       (!['ACTIVE', 'STANDBY'].includes(actualMode) || !reasons.has(reason))) ||
     (status === 'blocked' && !['local_stop', 'permission_denied', 'foreground_required', 'capture_failed',
       'clock_untrusted', 'microphone_unavailable'].includes(reason))) {
  fail(422, 'invalid_control_report', 'Invalid control report');
 }
 return {generation, revision, commandId, sequence, status, ...(status === 'stored' ? {} : {actualMode, reason})};
}
