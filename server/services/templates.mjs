// Floor-plan template store: one module, two backends.
//   createTemplateStore({ kv: env.TEMPLATES, fail })          — Cloudflare Worker (KV namespace)
//   createTemplateStore({ file: 'data/templates.json', fail }) — local Node server and tests
// Both use the same keys:
//   template:<id>             → the template JSON
//   templates:index           → [{ id, name, updated_at }]   (so a request never lists all keys)
//   template:<id>:v<ms>       → a saved version; the last 10 are kept
// The built-in «Минимал» and «Артистик» (js/simulation/layouts.js) are never stored or changed here;
// they are merged into every list. If KV is missing, slow or failing, list() still returns them.
// Templates are checked with js/simulation/template-sanitize.js; starters with sanitizeLayout.
import { LAYOUTS } from '../../js/simulation/layouts.js';
import { checkTemplate, TEMPLATE_ID, TEMPLATE_LIMITS } from '../../js/simulation/template-sanitize.js';
import { sanitizeLayout } from './visualization.mjs';

const INDEX = 'templates:index', HISTORY = 10, MAX_TEMPLATES = 200;
const key = id => `template:${id}`;
const BUILT_INS = Object.freeze(['minimal', 'artistic'].map(id => Object.freeze({ id, name: LAYOUTS[id].name, base: id, look: null, starter: { preset: id, overrides: {} }, builtIn: true, updated_at: null })));
const builtIn = id => BUILT_INS.find(t => t.id === id) || null;
const copy = value => JSON.parse(JSON.stringify(value));
const checkStarter = layout => { const clean = sanitizeLayout(layout); return clean && !clean.version ? clean : null; };

// A KV-like map in a JSON file. Node only: node:fs is loaded when the file backend is first used.
function fileBackend(path) {
  let queue = Promise.resolve();
  const load = async () => { const { readFile } = await import('node:fs/promises'); try { return JSON.parse(await readFile(path, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return {}; throw error; } };
  const save = async data => { const { writeFile, rename, mkdir } = await import('node:fs/promises'); const { dirname } = await import('node:path'); await mkdir(dirname(path), { recursive: true }); await writeFile(path + '.tmp', JSON.stringify(data), { mode: 0o600 }); await rename(path + '.tmp', path); };
  // Writes run one after another; a failed write is reported to its caller and does not block the next one.
  const change = fn => (queue = queue.catch(() => { }).then(async () => { const data = await load(); fn(data); await save(data); }));
  return {
    get: async k => (await load())[k] ?? null,
    put: (k, v) => change(data => { data[k] = v; }),
    delete: k => change(data => { delete data[k]; }),
    list: async ({ prefix }) => ({ keys: Object.keys(await load()).filter(k => k.startsWith(prefix)).map(name => ({ name })) })
  };
}

export function createTemplateStore({ kv, file, fail, now = () => new Date().toISOString(), cacheTtl = 60 } = {}) {
  const store = kv ? kv : file ? fileBackend(file) : null;
  const read = async k => { const value = await store.get(k, kv ? { cacheTtl } : undefined); return typeof value === 'string' ? JSON.parse(value) : value; };
  const fresh = async k => { const value = await store.get(k); return typeof value === 'string' ? JSON.parse(value) : value; };
  const write = (k, v) => store.put(k, kv ? JSON.stringify(v) : v);
  const need = () => { if (!store) fail(503, 'templates_unavailable', 'Загварын сан одоогоор холбогдоогүй байна.'); };
  const valid = input => { const { template, error } = checkTemplate(input, checkStarter); if (error) fail(400, 'invalid_template', error); return template; };
  // Writes of one store run one after another, so two saves never lose each other's index entry.
  let lock = Promise.resolve();
  const serial = fn => (lock = lock.catch(() => { }).then(fn));
  const index = async () => { const list = await fresh(INDEX); return Array.isArray(list) ? list : []; };
  async function remember(template) {
    // Save this version and keep only the newest HISTORY versions of the template.
    await write(`${key(template.id)}:v${Date.parse(template.updated_at) || Date.now()}`, template);
    const versions = (await store.list({ prefix: `${key(template.id)}:v` })).keys.map(k => k.name).sort((a, b) => Number(b.split(':v').pop()) - Number(a.split(':v').pop()));
    for (const old of versions.slice(HISTORY)) await store.delete(old);
  }
  async function save(template, entries) {
    await write(key(template.id), template);
    await write(INDEX, entries);
    await remember(template);
    return copy(template);
  }

  return {
    builtIns: () => copy(BUILT_INS),
    // Built-ins first, then saved templates by name. A storage failure never fails the list.
    async list() {
      if (!store) return { templates: copy(BUILT_INS), source: 'built-in' };
      try {
        const entries = (await read(INDEX)) || [];
        const saved = (await Promise.all((Array.isArray(entries) ? entries : []).slice(0, MAX_TEMPLATES).map(e => read(key(e.id)).catch(() => null))))
          .filter(t => t && TEMPLATE_ID.test(t.id) && !builtIn(t.id)).sort((a, b) => a.name.localeCompare(b.name, 'mn'));
        return { templates: [...copy(BUILT_INS), ...saved], source: kv ? 'kv' : 'file' };
      } catch {
        return { templates: copy(BUILT_INS), source: 'built-in', degraded: true };
      }
    },
    async get(id) { const b = builtIn(id); if (b) return copy(b); need(); const t = await fresh(key(id)); if (!t) fail(404, 'not_found', 'Загвар олдсонгүй.'); return t; },
    create(input, authorize) { return serial(async () => {
      need(); const template = valid(input);
      if (builtIn(template.id) || await fresh(key(template.id))) fail(409, 'template_exists', 'Ийм id-тай загвар аль хэдийн байна.');
      const entries = await index(); if (entries.length >= MAX_TEMPLATES) fail(409, 'too_many_templates', `Хамгийн ихдээ ${MAX_TEMPLATES} загвар.`);
      template.updated_at = now();
      if(authorize) await authorize();
      return save(template, [...entries, { id: template.id, name: template.name, updated_at: template.updated_at }]);
    }); },
    update(id, input, authorize) { return serial(async () => {
      if (builtIn(id)) fail(403, 'built_in_template', 'Суурь загварыг өөрчлөх боломжгүй. Хуулбарлаад засна уу.');
      need(); if (!await fresh(key(id))) fail(404, 'not_found', 'Загвар олдсонгүй.');
      const template = valid({ ...input, id }); template.updated_at = now();
      const entries = (await index()).filter(e => e.id !== id);
      if(authorize) await authorize();
      return save(template, [...entries, { id, name: template.name, updated_at: template.updated_at }]);
    }); },
    remove(id, authorize) { return serial(async () => {
      if (builtIn(id)) fail(403, 'built_in_template', 'Суурь загварыг устгах боломжгүй.');
      need(); if (!await fresh(key(id))) fail(404, 'not_found', 'Загвар олдсонгүй.');
      // The saved versions stay (history); cafés that used the template keep their copy.
      const entries = (await index()).filter(e => e.id !== id);
      if(authorize) await authorize();
      await write(INDEX, entries);
      await store.delete(key(id));
      return { ok: true, id };
    }); },
    async duplicate(id, input = {}, authorize) {
      const source = await this.get(id), taken = new Set([...BUILT_INS.map(t => t.id), ...(await index()).map(e => e.id)]);
      let newId = typeof input.id === 'string' && input.id ? input.id : `${id.slice(0, 34)}-copy`, n = 2;
      if (!input.id) while (taken.has(newId)) newId = `${id.slice(0, 32)}-copy-${n++}`;
      const name = typeof input.name === 'string' && input.name.trim() ? input.name : `${source.name} (хуулбар)`.slice(0, TEMPLATE_LIMITS.name);
      return this.create({ ...source, id: newId, name, builtIn: false }, authorize);
    }
  };
}
