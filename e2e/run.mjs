// `pnpm e2e` (10-chat-voice-deals S3, criteria 16-16c): one stack for each Playwright project
// (desktop, phone), at the same time, because the tests of one stack share its data and run one by
// one. A stack is its own Postgres, Redis and S3 (compose project `superbaileys-e2e-<project>`), the
// built api and web on free ports with an explicit environment (never `.env`), a seeded database and
// Playwright. Everything is removed at the end, also when a test fails or the run is interrupted.
// Never starts wa-gateway or the worker: of its queues only `store-send` and `store-check` run, by
// themselves.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const PROJECTS = ['desktop', 'phone'];
const composeOf = (project) => [
  'compose',
  '-p',
  `superbaileys-e2e-${project}`,
  '-f',
  join(here, 'compose.e2e.yml'),
];

if (process.env.NODE_ENV === 'production') {
  console.error('e2e: refusing to run with NODE_ENV=production');
  process.exit(1);
}

// `--project=phone` or `--project phone` runs only that stack
const args = process.argv.slice(2);
const wanted = [];
for (let i = 0; i < args.length; ) {
  const [, inline] = /^--project(?:=(.*))?$/.exec(args[i]) ?? [];
  if (inline === undefined && args[i] !== '--project') {
    i += 1;
    continue;
  }
  wanted.push(inline ?? args[i + 1]);
  args.splice(i, inline === undefined ? 2 : 1);
}
for (const p of wanted) {
  if (!PROJECTS.includes(p)) {
    console.error(`e2e: unknown project ${p}; use ${PROJECTS.join(' or ')}`);
    process.exit(1);
  }
}
// `--demo` (`pnpm screenshots`): the demo workspace instead of the tests' one, and its pictures instead of the tests
const demo = args[0] === '--demo';
if (demo) args.shift();
const projects = demo ? ['demo'] : wanted.length > 0 ? [...new Set(wanted)] : PROJECTS;

const log = (m) => console.log(`e2e: ${m}`);

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: root, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited ${r.status}`);
  return r;
}

/** As `run`, without holding the other stack up. Resolves with the exit code and the output. */
function runAsync(cmd, args, { echo = false, ...opts } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: root, ...opts });
    children.push(child);
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (b) => {
      stdout += b;
      if (echo) process.stdout.write(b);
    });
    child.stderr?.on('data', (b) => {
      stderr += b;
    });
    child.once('error', reject);
    child.once('close', (status) => resolve({ status: status ?? 1, stdout, stderr }));
  });
}

const givenPorts = new Set();
/** A port nobody listens on, never the same one twice: the other stack may not listen on its own yet. */
async function freePort() {
  const port = await new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
  if (givenPorts.has(port)) return freePort();
  givenPorts.add(port);
  return port;
}

function hostPort(compose, service, port) {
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
  log('removing the compose projects and their volumes');
  for (const p of projects) {
    spawnSync('docker', [...composeOf(p), 'down', '-v', '--remove-orphans', '--timeout', '5'], {
      stdio: 'inherit',
    });
  }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, () => {
    cleanup();
    process.exit(130);
  });
}

/** Starts the stack of one Playwright project, seeds it and runs its tests; resolves with the exit code. */
async function runStack(project) {
  const compose = composeOf(project);
  log(`${project}: starting postgres, redis and s3`);
  const up = await runAsync('docker', [...compose, 'up', '-d', '--wait'], { stdio: 'inherit' });
  if (up.status !== 0) throw new Error(`${project}: docker compose up exited ${up.status}`);
  const pg = hostPort(compose, 'postgres', 5432);
  const redis = hostPort(compose, 'redis', 6379);
  const s3 = hostPort(compose, 's3', 8333);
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
  // GitHub's runner ends what a cancelled job leaves running, but only finds processes that have this.
  if (process.env.RUNNER_TRACKING_ID) base.RUNNER_TRACKING_ID = process.env.RUNNER_TRACKING_ID;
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
  log(`${project}: starting the api`);
  const api = start(`${project} api`, 'node', ['dist/main.js'], apiEnv, join(root, 'apps/api'));
  await waitFor(`http://127.0.0.1:${apiPort}/health`, 90_000).catch((e) => {
    console.error(api.output());
    throw e;
  });

  // 70-store-sale-link: won deals reach the simulated store
  start(
    `${project} store-send`,
    'node',
    ['--import', 'tsx', 'test/serve-store-send.ts'],
    apiEnv,
    join(root, 'apps/worker'),
  );

  log(`${project}: seeding`);
  const seed = await runAsync('node', ['--import', 'tsx', demo ? 'demo/seed.ts' : 'seed.ts'], {
    cwd: here,
    env: { ...base, DATABASE_OWNER_URL: ownerUrl },
  });
  if (seed.status !== 0) throw new Error(`${project}: seed failed\n${seed.stderr}`);
  const seeded = seed.stdout.trim().split('\n').pop();

  log(`${project}: starting web`);
  start(
    `${project} web`,
    join(root, 'apps/web/node_modules/.bin/next'),
    ['start', '--port', String(webPort), '--hostname', '127.0.0.1'],
    { ...base, NODE_ENV: 'production', API_INTERNAL_URL: `http://127.0.0.1:${apiPort}` },
    join(root, 'apps/web'),
  );
  await waitFor(`http://127.0.0.1:${webPort}/login`, 60_000);

  if (demo) {
    log('taking the pictures');
    const shots = await runAsync('node', ['--import', 'tsx', 'demo/shots.ts', ...args], {
      cwd: here,
      stdio: 'inherit',
      env: {
        ...process.env,
        DATABASE_OWNER_URL: ownerUrl,
        E2E_BASE_URL: `http://127.0.0.1:${webPort}`,
        E2E_SEED: seeded,
      },
    });
    ran = true;
    return shots.status;
  }

  log(`${project}: running the browser tests`);
  const pw = await runAsync(
    join(here, 'node_modules/.bin/playwright'),
    // a filter may match tests of one size only
    ['test', `--project=${project}`, ...(args.length > 0 ? ['--pass-with-no-tests'] : []), ...args],
    {
      cwd: here,
      stdio: ['inherit', 'pipe', 'inherit'],
      echo: true,
      env: {
        ...process.env,
        E2E_BASE_URL: `http://127.0.0.1:${webPort}`,
        E2E_SEED: seeded,
        E2E_PROJECT: project,
      },
    },
  );
  if (/^Running [1-9]\d* tests? using/m.test(pw.stdout)) ran = true;
  return pw.status;
}

let code = 1;
let ran = false;
try {
  if (process.env.E2E_SKIP_BUILD !== '1') {
    log('building api and web');
    // the skeletons of a new page or tab stay for a moment (AD-119), which would add up on every page
    process.env.NEXT_PUBLIC_SKELETON_MIN_MS = '0';
    run('pnpm', ['--filter', '@superbaileys/api', '--filter', '@superbaileys/web', 'build']);
  }
  const codes = await Promise.all(projects.map(runStack));
  code = codes.find((c) => c !== 0) ?? 0;
  if (!ran && code === 0) throw new Error('no test matches');
} catch (err) {
  console.error(`e2e: ${err instanceof Error ? err.message : err}`);
  code = 1;
} finally {
  cleanup();
}
process.exit(code);
