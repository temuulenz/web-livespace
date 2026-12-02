// Creates an admin account (or promotes an existing one) in the configured database.
import { loadConfig } from './config.mjs';
import { openDatabase } from './lib/db.mjs';
import { hiddenPassword } from './lib/operator-password.mjs';
import { ensureAdmin } from './seed.mjs';

async function passwordFromStdin() {
  process.stdin.setEncoding('utf8');
  let value = '';
  for await (const chunk of process.stdin) {
    value += chunk;
    if (value.length > 202) throw new Error('Invalid password input');
  }
  value = value.replace(/\r?\n$/, '');
  if (/[\r\n]/.test(value)) throw new Error('Expected one password line');
  return value;
}

const [email, ...options] = process.argv.slice(2);
const fromStdin = options[0] === '--password-stdin';
if (fromStdin) options.shift();
const hasName = options.length === 2 && options[0] === '--name' && options[1] && !options[1].startsWith('--');
if (!email || email.startsWith('--') || (options.length && !hasName)) {
  console.error('Usage: npm run create-admin -- EMAIL [--password-stdin] [--name NAME]');
  process.exit(1);
}
let db;
try {
  const password = await (fromStdin ? passwordFromStdin() : hiddenPassword('Admin password (hidden): '));
  if (password.length < 10 || password.length > 200) {
    console.error('Enter a password of 10–200 characters.');
    process.exitCode = 1;
  } else {
    db = openDatabase(loadConfig().dbFile);
    await ensureAdmin(db, email, password, options[1]);
    console.log('Administrator ready.');
  }
} catch {
  console.error('Administrator setup failed. Check the password input and database permissions.');
  process.exitCode = 1;
} finally {
  db?.close();
}
