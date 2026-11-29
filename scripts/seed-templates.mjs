// Write the built-in templates «Минимал» and «Артистик» (js/simulation/layouts.js, marked builtIn)
// into the template store, so the store holds a readable copy next to admin-made templates.
// The site does not need this: the built-ins always come from layouts.js as the fallback.
//
//   node scripts/seed-templates.mjs                 local Node server file (LS_DATA_DIR or data/templates.json)
//   node scripts/seed-templates.mjs --file <path>   another JSON file
//   node scripts/seed-templates.mjs --local         local Wrangler KV (wrangler.dev.jsonc, binding TEMPLATES)
//   node scripts/seed-templates.mjs --remote        Cloudflare KV of that config's account (uses wrangler login)
//   add --config <wrangler.*.jsonc> to use another Wrangler config, --persist-to <dir> for another local state.
//
// Idempotent: only the keys template:minimal and template:artistic are written. Those ids are
// reserved for built-ins, so admin-made templates are never overwritten. The index is not changed.
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, mkdir, rename, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createTemplateStore } from '../server/services/templates.mjs';

const args = process.argv.slice(2), option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const builtIns = createTemplateStore({ fail: (status, code, message) => { throw new Error(message); } }).builtIns();
const now = new Date().toISOString();
const records = builtIns.map(t => [`template:${t.id}`, { ...t, updated_at: now }]);

if (args.includes('--local') || args.includes('--remote')) {
  const where = args.includes('--remote') ? '--remote' : '--local', config = option('--config') || 'wrangler.dev.jsonc';
  // The value goes through a temporary file (--path), so no shell quoting touches the JSON.
  const dir = await mkdtemp(join(tmpdir(), 'livespace-seed-'));
  try {
    for (const [key, value] of records) {
      const path = join(dir, key.replace(/\W/g, '_') + '.json'); await writeFile(path, JSON.stringify(value));
      execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['wrangler', 'kv', 'key', 'put', key, '--path', path, '--binding', 'TEMPLATES', '--config', config, where, ...(option('--persist-to') ? ['--persist-to', option('--persist-to')] : [])], { stdio: 'inherit', shell: process.platform === 'win32' });
      console.log(`${where.slice(2)} KV: ${key}`);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
} else {
  const file = resolve(option('--file') || join(process.env.LS_DATA_DIR || 'data', 'templates.json'));
  let data = {}; try { data = JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const [key, value] of records) data[key] = value;
  await mkdir(dirname(file), { recursive: true }); await writeFile(file + '.tmp', JSON.stringify(data), { mode: 0o600 }); await rename(file + '.tmp', file);
  console.log(`file ${file}: ${records.map(([key]) => key).join(', ')}`);
}
