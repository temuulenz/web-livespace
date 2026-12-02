// Floor-plan templates on the Worker: the same routes and responses as server/routes/templates.mjs,
// stored in the KV namespace bound as TEMPLATES (server/services/templates.mjs). Without the binding
// (e.g. production before its namespace exists) GET returns the built-in templates and writes answer 503.
import { createTemplateStore } from '../server/services/templates.mjs';
import { fail, session, body, json, guard } from './core.mjs';

export async function templatesRoute(req, env, limit) {
  const u = new URL(req.url), list = u.pathname === '/api/v1/templates', m = /^\/api\/v1\/admin\/templates(?:\/([^/]+)(\/duplicate)?)?$/.exec(u.pathname);
  if (!list && !m) return null;
  const templates = createTemplateStore({ kv: env.TEMPLATES, fail });
  if (list) { if (req.method !== 'GET') fail(405, 'method_not_allowed', 'Method not allowed'); limit('templates:' + (req.headers.get('cf-connecting-ip') || 'local'), 120, 60000); return json(await templates.list()); }
  const user = await session(env.DB, req); guard(user, 'admin');
  limit(`templates:${user.id}`, 60, 60000);
  const authorize = async () => guard(await session(env.DB, req), 'admin');
  const id = m[1] ? decodeURIComponent(m[1]) : null, input = () => body(req, 72 * 1024);
  if (!id && req.method === 'POST') return json({ template: await templates.create(await input(), authorize) }, 201);
  if (id && m[2] && req.method === 'POST') return json({ template: await templates.duplicate(id, await input(), authorize) }, 201);
  if (id && !m[2] && req.method === 'PUT') return json({ template: await templates.update(id, await input(), authorize) });
  if (id && !m[2] && req.method === 'DELETE') return json(await templates.remove(id, authorize));
  fail(405, 'method_not_allowed', 'Method not allowed');
}
