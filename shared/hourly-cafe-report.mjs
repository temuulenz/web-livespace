const timezone = 'Asia/Ulaanbaatar';
const day = 86_400_000;
const localDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit'
});

export function hourlyReportRange(query, fail, now = Date.now()) {
  const { range = 'today', source = 'real' } = query;
  if (!['today', 'yesterday', 'week'].includes(range)) {
    fail(422, 'invalid_range', 'range must be today, yesterday or week');
  }
  if (!['real', 'simulated'].includes(source)) {
    fail(422, 'invalid_source', 'source must be real or simulated');
  }
  const midnight = Date.parse(localDate.format(now) + 'T00:00:00+08:00');
  const start = midnight - (range === 'week' ? 6 : range === 'yesterday' ? 1 : 0) * day;
  const end = range === 'yesterday' ? midnight : now;
  return { range, source, timezone, interval: 60, since: new Date(start).toISOString(), until: new Date(end).toISOString() };
}

export function hourlyReport(range, history) {
  const { interval, ...window } = range;
  const hours = (history?.aggregates ?? []).filter(hour => hour.sampleCount > 0)
    .map(({ timestamp, localHour, dayOfWeek, averageObservedPeople, sampleCount }) =>
      ({ timestamp, localHour, dayOfWeek, averageObservedPeople, sampleCount }));
  const busiestHour = hours.reduce((busiest, hour) =>
    !busiest || hour.averageObservedPeople > busiest.averageObservedPeople ? hour : busiest, null);
  return { ...window, intervalMinutes: interval, deviceId: history?.deviceId ?? null,
    status: hours.length ? 'available' : 'no_data', hours, busiestHour };
}

// Use the same stored sample criteria for device selection and aggregation.
export const HISTORY_SAMPLE_FILTER = `is_test = ?
      AND unixepoch(ts) IS NOT NULL AND unixepoch(received_at, 'subsec') - unixepoch(ts, 'subsec') BETWEEN -60 AND ?
      AND (observed_people IS NULL OR (typeof(observed_people) = 'integer' AND observed_people BETWEEN 0 AND 10000))
      AND (occupancy_confidence IS NULL OR occupancy_confidence BETWEEN 0 AND 1)
      AND (noise_dbfs IS NULL OR noise_dbfs BETWEEN -160 AND 0)
      AND (noise_rms IS NULL OR noise_rms BETWEEN 0 AND 1)
      AND (noise_db IS NULL OR (noise_calibrated = 1 AND noise_db BETWEEN 0 AND 140))`;
// Keep a quiet café's exact lookup out of the global source/time range.
export const HOURLY_REPORT_DEVICE = `SELECT device_id FROM measurements INDEXED BY measurements_cafe_ts
  WHERE cafe_id=? AND data_source=? AND ts>=? AND ts<? AND message_id IS NOT NULL
    AND observed_people IS NOT NULL AND ${HISTORY_SAMPLE_FILTER}
  ORDER BY ts DESC,id DESC LIMIT 1`;
