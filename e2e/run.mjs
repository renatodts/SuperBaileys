// `pnpm e2e` (10-chat-voice-deals S3, criteria 16-16c): its own Postgres, Redis and S3 in the
// compose project `superbaileys-e2e`, the built api and web on free ports with an explicit
// environment (never `.env`), a seeded database, Playwright, then everything removed, also when a
// test fails or the run is interrupted. Never starts wa-gateway or the worker: of its queues only
// `store-send` and `store-check` run, by themselves.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const PROJECT = 'superbaileys-e2e';
const compose = ['compose', '-p', PROJECT, '-f', join(here, 'compose.e2e.yml')];

if (process.env.NODE_ENV === 'production') {
  console.error('e2e: refusing to run with NODE_ENV=production');
  process.exit(1);
}

const log = (m) => console.log(`e2e: ${m}`);

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: root, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited ${r.status}`);
  return r;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function hostPort(service, port) {
  const r = spawnSync('docker', [...compose, 'port', service, String(port)], { encoding: 'utf8' });
  const out = r.stdout.trim().split('\n')[0] ?? '';
  const p = Number(out.split(':').pop());
  if (!p) throw new Error(`no host port for ${service}:${port}`);
  return p;
}

async function waitFor(url, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${url}`);
}

const children = [];
function start(name, cmd, args, env, cwd) {
  const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = [];
  const keep = (b) => {
    out.push(b);
    if (out.length > 400) out.shift();
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  child.on('exit', (code) => {
    if (code && !stopping) {
      console.error(`e2e: ${name} exited ${code}\n${Buffer.concat(out).toString()}`);
    }
  });
  children.push(child);
  return { child, output: () => Buffer.concat(out).toString() };
}

let stopping = false;
let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  log('removing the compose project and its volumes');
  spawnSync('docker', [...compose, 'down', '-v', '--remove-orphans', '--timeout', '5'], {
    stdio: 'inherit',
  });
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, () => {
    cleanup();
    process.exit(130);
  });
}

let code = 1;
try {
  if (process.env.E2E_SKIP_BUILD !== '1') {
    log('building api and web');
    run('pnpm', ['--filter', '@superbaileys/api', '--filter', '@superbaileys/web', 'build']);
  }
  log('starting postgres, redis and s3');
  run('docker', [...compose, 'up', '-d', '--wait']);
  const pg = hostPort('postgres', 5432);
  const redis = hostPort('redis', 6379);
  const s3 = hostPort('s3', 8333);
  const apiPort = await freePort();
  const webPort = await freePort();

  const ownerUrl = `postgres://superbaileys:e2epgpassword@127.0.0.1:${pg}/superbaileys`;
  // An explicit environment: nothing comes from the developer's shell or `.env`.
  const base = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: 'test',
    LOG_LEVEL: 'warn',
  };
  if (process.env.NODE_EXTRA_CA_CERTS) base.NODE_EXTRA_CA_CERTS = process.env.NODE_EXTRA_CA_CERTS;
  const apiEnv = {
    ...base,
    PORT: String(apiPort),
    APP_SECRET: 'e2e-app-secret-0000000000000000000000000',
    DATABASE_OWNER_URL: ownerUrl,
    APP_DB_PASSWORD: 'e2eappdbpassword',
    DATABASE_URL: `postgres://superbaileys_app:e2eappdbpassword@127.0.0.1:${pg}/superbaileys`,
    REDIS_URL: `redis://:e2eredispassword@127.0.0.1:${redis}`,
    S3_ENDPOINT: `http://127.0.0.1:${s3}`,
    S3_REGION: 'us-east-1',
    S3_BUCKET: 'superbaileys-e2e',
    S3_ACCESS_KEY: 'e2es3accesskey',
    S3_SECRET_KEY: 'e2es3secretkey',
    // 13-ai-agents: the AI screens' tests run a fake provider on this host
    AI_PRIVATE_HOSTS: '127.0.0.1',
    // 69-store-products: the store tests run a simulated store on this host
    STORE_MODE: 'test',
    STORE_SIM_HOSTS: '127.0.0.1',
    // 52-agency-domains: turns registration on; `.invalid` never resolves
    CUSTOM_DOMAIN_TARGET: 'clientes.e2e.invalid',
  };
  log('starting the api');
  const api = start('api', 'node', ['dist/main.js'], apiEnv, join(root, 'apps/api'));
  await waitFor(`http://127.0.0.1:${apiPort}/health`, 90_000).catch((e) => {
    console.error(api.output());
    throw e;
  });

  // 70-store-sale-link: won deals reach the simulated store
  start(
    'store-send',
    'node',
    ['--import', 'tsx', 'test/serve-store-send.ts'],
    apiEnv,
    join(root, 'apps/worker'),
  );

  log('seeding');
  const seed = spawnSync('node', ['--import', 'tsx', 'seed.ts'], {
    cwd: here,
    env: { ...base, DATABASE_OWNER_URL: ownerUrl },
    encoding: 'utf8',
  });
  if (seed.status !== 0) throw new Error(`seed failed\n${seed.stderr}`);
  const seeded = seed.stdout.trim().split('\n').pop();

  log('starting web');
  start(
    'web',
    join(root, 'apps/web/node_modules/.bin/next'),
    ['start', '--port', String(webPort), '--hostname', '127.0.0.1'],
    { ...base, NODE_ENV: 'production', API_INTERNAL_URL: `http://127.0.0.1:${apiPort}` },
    join(root, 'apps/web'),
  );
  await waitFor(`http://127.0.0.1:${webPort}/login`, 60_000);

  log('running the browser tests');
  const pw = spawnSync(
    join(here, 'node_modules/.bin/playwright'),
    ['test', ...process.argv.slice(2)],
    {
      cwd: here,
      stdio: 'inherit',
      env: {
        ...process.env,
        E2E_BASE_URL: `http://127.0.0.1:${webPort}`,
        E2E_SEED: seeded,
      },
    },
  );
  code = pw.status ?? 1;
} catch (err) {
  console.error(`e2e: ${err instanceof Error ? err.message : err}`);
  code = 1;
} finally {
  cleanup();
}
process.exit(code);
