import * as promotionRoutes from './routes/promotions.mjs';
import * as analyticsRoutes from './routes/analytics.mjs';
import {randomUUID} from 'node:crypto';
import * as reviewRoutes from './routes/reviews.mjs';
import * as inventoryRoutes from './routes/inventory.mjs';
// Assembles the LiveSpace backend: API routes + the static website, one process.
import { createServer } from 'node:http';
import { createRouter, createStaticHandler, parseCookies, badRequest, sendError, sendJson, SECURITY_HEADERS, HttpError } from './lib/http.mjs';
import { openDatabase } from './lib/db.mjs';
import { createSessions, createRateLimiter, SESSION_COOKIE, clientAddress, sameOrigin } from './lib/auth.mjs';
import { createRealtimeHub } from './lib/realtime.mjs';
import { createCafeService } from './services/cafes.mjs';
import { createUploads } from './services/uploads.mjs';
import { createCustomizer } from './services/visualization.mjs';
import { createSensorService } from './services/sensors.mjs';
import { createSensorGateway } from './lib/sensor-gateway.mjs';
import { seedDemoCafes, ensureAdmin } from './seed.mjs';
import * as menuRoutes from './routes/menu.mjs';
import * as publicRoutes from './routes/public.mjs';
import * as authRoutes from './routes/auth.mjs';
import * as partnerRoutes from './routes/partner.mjs';
import * as ownerRoutes from './routes/owner.mjs';
import * as adminRoutes from './routes/admin.mjs';
import * as ingestRoutes from './routes/ingest.mjs';
import * as userManagementRoutes from './routes/user-management.mjs';
import * as sensorHistoryRoutes from './routes/sensor-history.mjs';
import * as templateRoutes from './routes/templates.mjs';

export async function createApp(config) {
  const db = openDatabase(config.dbFile);
  if (config.seedDemo) seedDemoCafes(db);
  if (config.adminEmail && config.adminPassword) await ensureAdmin(db, config.adminEmail, config.adminPassword);

  const deps = {
    db, config,
    sessions: createSessions(db, { days: config.sessionDays, secure: config.secureCookies }),
    hub: createRealtimeHub(),
    limit: createRateLimiter(),
    cafes: createCafeService(db, config),
    uploads: createUploads(config.dataDir),
    customizer: createCustomizer({ provider: config.visualizationProvider })
  };

  const api = createRouter();
  for (const routes of [analyticsRoutes, promotionRoutes, reviewRoutes, inventoryRoutes, menuRoutes, publicRoutes, authRoutes, partnerRoutes, ownerRoutes, adminRoutes, ingestRoutes, sensorHistoryRoutes, userManagementRoutes, templateRoutes]) routes.register(api, deps);
  const serveStatic = createStaticHandler(config.staticDir);

  async function handle(req, res) {
    const requestId = randomUUID();
    try {
      res.setHeader('X-Request-ID', requestId);
      for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(key, value);
      const url = URL.parse(req.url, 'http://localhost');
      if (!url) throw badRequest('Invalid request URL');
      const ctx = { req, res, url, path: url.pathname, method: req.method, query: Object.fromEntries(url.searchParams), params: {}, cookies: parseCookies(req.headers.cookie), requestId };
      ctx.scheme = (req.socket.encrypted || config.production || (config.trustProxy && req.headers['x-forwarded-proto'] === 'https')) ? 'https' : 'http';
      // Use the address the trusted proxy itself saw when it appends to the chain.
      ctx.ip = clientAddress(req, config.trustProxy);
      if (ctx.path.startsWith('/api/')) {
        ctx.user = deps.sessions.user(ctx.cookies[SESSION_COOKIE]);
        if (ctx.method !== 'GET' && ctx.method !== 'HEAD' && !ctx.path.startsWith('/api/v1/ingest/')) sameOrigin(ctx);
        if (!(await api.handle(ctx))) throw new HttpError(404, 'not_found', 'Unknown API endpoint');
        return;
      }
      if (await serveStatic(ctx)) return;
      sendJson(res, 404, { error: { code: 'not_found', message: 'Not found' } });
    } catch (error) {
      if (!(error instanceof HttpError)) console.error(JSON.stringify({timestamp:new Date().toISOString(),level:'error',service:'node-http',request_id:requestId,category:'internal'}));
      if (!res.destroyed && !res.writableEnded) sendError(res, error);
    }
  }

  const server = createServer(handle);
  deps.sensors = createSensorService(deps);
  deps.sensorGateway = createSensorGateway(server, deps);
  const purge = setInterval(() => {
    for (const [operation, run] of [['session_purge', deps.sessions.purge], ['analytics_purge', deps.analytics.purge]]) {
      try {
        run();
      } catch {
        console.error(JSON.stringify({timestamp: new Date().toISOString(), level: 'error', service: 'node-http', operation, category: 'maintenance_failed'}));
      }
    }
  }, 3600 * 1000);
  purge.unref();
  let closePromise;
  return {
    server, deps,
    listen: (port = config.port, host = config.host) => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => { server.off('error', reject); resolve(server.address()); });
    }),
    close() {
      return closePromise ??= (async () => {
        clearInterval(purge);
        await deps.sensorGateway.close();
        deps.hub.close();
        const stopped = new Promise(resolve => server.close(resolve));
        server.closeAllConnections?.();
        await stopped;
        db.close();
      })();
    }
  };
}
