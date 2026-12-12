import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const name = process.env.NEXUS_E2E_DB;
if (!/^nexuschat_test_e2e_[a-f0-9]{32}$/.test(name ?? '')) throw new Error('An isolated test database is required.');
const root = new URL('../', import.meta.url);
const children = [];
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill();
}
function launch(directory, args, env) {
  const child = spawn(process.execPath, args, {
    cwd: fileURLToPath(new URL(directory + '/', root)), env: { ...process.env, ...env }, stdio: 'inherit',
  });
  children.push(child);
  child.on('error', () => stop(1));
  child.on('exit', () => stop(stopping ? 0 : 1));
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

launch('backend', ['--import', 'tsx', 'src/server.ts'], {
  NODE_ENV: 'test', HOST: '127.0.0.1', PORT: '5008',
  MONGO_URI: 'mongodb://127.0.0.1:27017/' + name, APP_ORIGIN: 'http://localhost:5178',
  SESSION_SECRET: randomBytes(48).toString('hex'), REGISTRATION_CODE: '', STATIC_DIR: '', TRUST_PROXY_HOPS: '0',
});

for (let attempt = 0; !stopping && attempt < 120; attempt++) {
  const url = 'http://127.0.0.1:5008/health/ready';
  const probe = await fetch(url, { signal: AbortSignal.timeout(800) }).catch(() => null);
  if (probe?.ok && !stopping) {
    launch('frontend', ['node_modules/vite/bin/vite.js', '--host', 'localhost', '--port', '5178', '--strictPort'], {
      NEXUS_API_TARGET: 'http://127.0.0.1:5008',
    });
    break;
  }
  if (attempt === 119) {
    console.error('The isolated backend did not become ready.');
    stop(1);
  } else await delay(200);
}
