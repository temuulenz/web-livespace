// Floor-plan templates (server/services/templates.mjs). The local server keeps them in a JSON file
// in the data directory; the Cloudflare Worker uses KV (cloudflare/templates.mjs) with the same responses.
//   GET    /api/v1/templates                      built-ins + saved templates (storage failure → built-ins)
//   POST   /api/v1/admin/templates                create            (400 bad input, 409 existing id)
//   PUT    /api/v1/admin/templates/:id            update            (403 built-in, 404 missing)
//   DELETE /api/v1/admin/templates/:id            delete            (403 built-in); cafés keep their copy
//   POST   /api/v1/admin/templates/:id/duplicate  copy, also of a built-in
import { join } from 'node:path';
import { HttpError, readJson, sendJson } from '../lib/http.mjs';
import { requireRole, SESSION_COOKIE } from '../lib/auth.mjs';
import { createTemplateStore } from '../services/templates.mjs';

export function register(router, { config, limit, sessions }) {
  const fail = (...a) => { throw new HttpError(...a); };
  const templates = createTemplateStore({ file: join(config.dataDir, 'templates.json'), fail });
  const admin = requireRole('admin');
  const write = fn => async ctx => { admin(ctx); limit(`templates:${ctx.user.id}:${ctx.ip}`, 60, 60000); await fn(ctx); };
  const authorize = ctx => () => admin({ user: sessions.user(ctx.cookies[SESSION_COOKIE]) });
  const read = ctx => readJson(ctx, 72 * 1024);
  const id = ctx => decodeURIComponent(ctx.params.id);
  router.get('/api/v1/templates', async ctx => { limit(`templates:${ctx.ip}`, 120, 60000); sendJson(ctx.res, 200, await templates.list()); });
  router.post('/api/v1/admin/templates', write(async ctx => sendJson(ctx.res, 201, { template: await templates.create(await read(ctx), authorize(ctx)) })));
  router.put('/api/v1/admin/templates/:id', write(async ctx => sendJson(ctx.res, 200, { template: await templates.update(id(ctx), await read(ctx), authorize(ctx)) })));
  router.delete('/api/v1/admin/templates/:id', write(async ctx => sendJson(ctx.res, 200, await templates.remove(id(ctx), authorize(ctx)))));
  router.post('/api/v1/admin/templates/:id/duplicate', write(async ctx => sendJson(ctx.res, 201, { template: await templates.duplicate(id(ctx), await read(ctx), authorize(ctx)) })));
}
