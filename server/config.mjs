// Configuration from environment variables (all optional for local development).
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const int = (value, fallback, min, max) => { const n = Number.parseInt(value, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };

export function loadConfig(env = process.env, overrides = {}) {
  const dataDir = resolve(env.LS_DATA_DIR || join(root, 'data'));
  return {
    port: int(env.PORT, 8080, 0, 65535),
    host: env.HOST || '127.0.0.1',
    staticDir: root,
    dataDir,
    dbFile: env.LS_DB_FILE || join(dataDir, 'livespace.db'),
    // How often browsers poll when the live stream is unavailable (seconds, 15 s – 1 h).
    pollIntervalSec: int(env.LS_POLL_INTERVAL_SEC, 60, 15, 3600),
    // A café's live values are labelled outdated after this many seconds without data.
    staleAfterSec: int(env.LS_STALE_AFTER_SEC, 900, 60, 86400),
    // A device is shown offline when it has not reported for this long.
    deviceOfflineSec: int(env.LS_DEVICE_OFFLINE_SEC, 600, 60, 86400),
    production: env.NODE_ENV === 'production',
    sensorMaxPayloadBytes: int(env.LS_SENSOR_MAX_PAYLOAD_BYTES, 16384, 1024, 65536),
    sensorRatePerMinute: int(env.LS_SENSOR_RATE_PER_MINUTE, 120, 1, 3600),
    sensorHeartbeatMs: int(env.LS_SENSOR_HEARTBEAT_MS, 30000, 1000, 120000),
    sensorStaleAfterSec: int(env.LS_SENSOR_STALE_AFTER_SEC, 30, 5, 86400),
    sensorMaxConnections: int(env.LS_SENSOR_MAX_CONNECTIONS, 500, 1, 10000),
    sensorRetentionDays: int(env.LS_SENSOR_RETENTION_DAYS, 0, 0, 3650),
    sensorExpectedIntervalSec: int(env.LS_SENSOR_EXPECTED_INTERVAL_SEC, 5, 1, 300),
    publicRegistrationEnabled: env.LS_PUBLIC_REGISTRATION_ENABLED === '1',
    ownerSelfRegistrationEnabled: env.LS_OWNER_SELF_REGISTRATION_ENABLED === '1',
    sessionDays: int(env.LS_SESSION_DAYS, 30, 1, 365),
    secureCookies: env.NODE_ENV === 'production' || env.LS_SECURE_COOKIES === '1',
    trustProxy: env.LS_TRUST_PROXY === '1',
    maxPhotoBytes: int(env.LS_MAX_PHOTO_MB, 4, 1, 20) * 1024 * 1024,
    // Demo cafes seed only in development unless explicitly requested; production never seeds by default.
    seedDemo: env.LS_SEED_DEMO ? env.LS_SEED_DEMO !== '0' : env.NODE_ENV !== 'production',
    // Optional Phase 11E analytics intake (default off, matching Cloudflare LS_ANALYTICS_ENABLED).
    analyticsEnabled: env.LS_ANALYTICS_ENABLED === '1',
    adminEmail: env.LS_ADMIN_EMAIL || '',
    adminPassword: env.LS_ADMIN_PASSWORD || '',
    visualizationProvider: undefined,
    ...overrides
  };
}
