// Updates an install that has data, as an operator does (AD-147): installs the version FROM out of its published
// images, fills it with the browser tests' seed of that version, updates it with its own superbaileys.sh to the images
// that build.sh made, and goes back to the backup of that update. Fails unless every row, file and key is still there,
// each person sees the same, and what waited in the queue goes on. Removes all it started.
// Nothing here is real: the numbers are made up and the gateway cannot find WhatsApp's address.
// Env: VERSION, PREFIX (as in build.sh), FROM (previous.sh), OLD (a checkout of FROM, installed),
// WEB_PORT (default 3910), PULL_FROM=no takes the images of FROM that this machine has.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareRows, compareSeen, parseAccepted } from './update-data.mjs';

const { VERSION, PREFIX, FROM, OLD, WEB_PORT = '3910', PULL_FROM = 'yes' } = process.env;
for (const [name, value] of Object.entries({ VERSION, PREFIX, FROM, OLD })) {
  if (!value) throw new Error(`${name} is not set`);
}
const PROJECT = 'superbaileys-update';
const APPS = ['api', 'worker', 'wa-gateway', 'web'];
const accepted = parseAccepted(
  readFileSync(join(import.meta.dirname, 'update-accepted.txt'), 'utf8'),
);
const dir = mkdtempSync(join(tmpdir(), 'update-'));
const base = `http://127.0.0.1:${WEB_PORT}`;
const step = (text) => console.log(`\n== ${text}`);
const GREETING = 'The update test wrote this';
/** Printed, and kept in the summary of the run. */
const note = (text) => {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${text}\n`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(cmd, args, { env = {}, cwd = dir, input, show = false } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    input: input ?? '',
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, IMAGE_PREFIX: PREFIX, WEB_PORT, ...env },
  });
  if (show && r.stdout) console.log(r.stdout.trimEnd());
  if (r.status !== 0)
    throw new Error(`${cmd} ${args.join(' ')} exited ${r.status}\n${r.stderr || r.error}`);
  return r.stdout;
}
const compose = (...args) => run('docker', ['compose', ...args]);
const install = (args, PULL) => run('./superbaileys.sh', args, { env: { PULL }, show: true });
/** How the version FROM finds its tables; null is the default of the database user. */
let searchPath = null;
const sql = (query) =>
  run(
    'docker',
    [
      'compose',
      'exec',
      '-T',
      'postgres',
      'psql',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'superbaileys',
    ],
    {
      input: `${searchPath ? `set search_path = ${searchPath};\n` : ''}${query}`,
    },
  ).trim();
const setting = (name) =>
  new RegExp(`^${name}=(.*)$`, 'm').exec(readFileSync(join(dir, '.env'), 'utf8'))?.[1] ?? '';

function check(what, { problems, compared }) {
  if (problems.length > 0) throw new Error(`${what}:\n- ${problems.join('\n- ')}`);
  console.log(`${what}: ${compared} compared, all there`);
}
/** Runs them all, also after one that fails, so a version says at once everything that is wrong with it. */
async function everyCheck(checks) {
  const failed = [];
  for (const one of checks) {
    try {
      await one();
    } catch (err) {
      failed.push(err.message);
    }
  }
  if (failed.length > 0) throw new Error(failed.join('\n'));
}
async function until(what, ms, ready) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ready()) return;
    await sleep(1000);
  }
  throw new Error(`${what} did not happen in ${ms / 1000} s`);
}

/** Every row of the old version's tables, by the names that it uses: psql finds them as that version does. */
function readRows(tables) {
  const names = Object.keys(tables);
  const there = JSON.parse(
    sql(`select json_object_agg(n, (select json_agg(attname) from pg_attribute
      where attrelid = to_regclass(quote_ident(n)) and attnum > 0 and not attisdropped))
      from unnest(array[${names.map((n) => `'${n}'`)}]) n`),
  );
  const found = names.filter((n) => there[n]);
  const select = found.map((n) => {
    const columns = tables[n].columns.filter((c) => there[n].includes(c));
    return `select json_build_array('${n}', to_jsonb(t)) from (select ${columns.map((c) => `"${c}"`)} from "${n}") t;`;
  });
  const out = Object.fromEntries(
    found.map((n) => [n, { key: tables[n].key, columns: there[n], rows: [] }]),
  );
  for (const line of sql(select.join('\n')).split('\n').filter(Boolean)) {
    const [name, row] = JSON.parse(line);
    out[name].rows.push(row);
  }
  return out;
}
/** Before the update: only the columns that the version's code names count, and all of them must be there. */
const asUsed = (rows, tables) => {
  const gone = Object.keys(tables).filter((n) => !rows[n]);
  if (gone.length > 0) throw new Error(`the old install has no table ${gone.join(', ')}`);
  return Object.fromEntries(
    Object.entries(rows).map(([n, t]) => [n, { ...t, columns: tables[n].columns }]),
  );
};

/** A request of its own: a connection that is kept would be of the containers before the update. */
const ask = (path, init = {}) =>
  fetch(`${base}${path}`, { ...init, headers: { ...init.headers, connection: 'close' } });

async function signIn(email, password) {
  const r = await ask('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sb-csrf': '1' },
    body: JSON.stringify({ email, password }),
  });
  if (r.status !== 200) throw new Error(`${email} cannot sign in: HTTP ${r.status}`);
  const cookie = r.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const call = async (path, method = 'GET', body = null, read = (res) => res.json()) => {
    const res = await ask(`/api${path}`, {
      method,
      headers: { cookie, 'x-sb-csrf': '1', ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    if (!res.ok)
      throw new Error(
        `${email}: ${method} ${path} answers HTTP ${res.status}: ${await res.text()}`,
      );
    return read(res);
  };
  call.email = email;
  return call;
}
/** The workspace of a number, by the name that this version gives it. */
const tenantOf = (n) =>
  n.workspace ? { workspaceId: n.workspace.id } : { companyId: n.company.id };

/** What each person sees in the panel, read as its pages do. */
async function look(people, password, dealContact) {
  const seen = {};
  for (const email of people) {
    const get = await signIn(email, password);
    const me = await get('/me');
    const member = me.workspaces ?? me.companies; // the name in v0.1.0
    const numbers = await get('/numbers');
    const mine = {
      conversations: new Set(),
      messages: [],
      contacts: [],
      flows: new Set(),
      deals: [],
    };
    for (const view of ['all', 'resolved', 'groups']) {
      let cursor = '';
      do {
        const page = await get(
          `/conversations?view=${view}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`,
        );
        for (const c of page.items) mine.conversations.add(c.id);
        cursor = page.nextCursor ?? '';
      } while (cursor);
    }
    for (const id of mine.conversations) {
      const { items } = await get(`/conversations/${id}/messages`);
      mine.messages.push(...items.map((m) => `${m.id} ${m.text}`));
    }
    for (let page = 1, total = 1; mine.contacts.length < total; page += 1) {
      const list = await get(`/contacts?page=${page}`);
      total = list.items.length > 0 ? list.total : 0;
      mine.contacts.push(...list.items.map((c) => `${c.id} ${c.name} ${c.phone}`));
    }
    for (const n of numbers) {
      if (!n.canManage) continue;
      const flows = await get(`/bot-agents?${new URLSearchParams(tenantOf(n))}`);
      for (const f of flows.items ?? flows) mine.flows.add(`${f.id} ${f.name}`);
    }
    if (mine.contacts.some((c) => c.startsWith(dealContact))) {
      const deals = await get(`/deals?contactId=${dealContact}`);
      mine.deals = deals.items.map((d) => `${d.id} ${d.title} ${d.valueCents}`);
    }
    seen[email] = {
      ...mine,
      workspaces: member.map((w) => `${w.id} ${w.role}`),
      numbers: numbers.map((n) => `${n.id} ${n.label}`),
      conversations: [...mine.conversations],
      flows: [...mine.flows],
    };
  }
  return seen;
}

async function healthy(version) {
  for (const [app, port] of [
    ['api', 3001],
    ['worker', 3002],
    ['wa-gateway', 3003],
  ]) {
    const says = compose(
      'exec',
      '-T',
      app,
      'node',
      '-e',
      `fetch('http://127.0.0.1:${port}/health').then((r) => r.json()).then((h) => console.log(h.version))`,
    ).trim();
    if (says !== version) throw new Error(`${app} says the version ${says}, not ${version}`);
  }
  if (compose('exec', '-T', 'web', 'printenv', 'APP_VERSION').trim() !== version)
    throw new Error('web has another version');
  const page = await ask('/login');
  if (page.status !== 200) throw new Error(`the panel answers HTTP ${page.status}`);
}
/** The gateway opened the stored session of every number and tries to connect, which it cannot here. */
const numbersTaken = (since) =>
  until(
    'the gateway taking the numbers',
    60_000,
    () =>
      sql(
        `select count(*) from wa_numbers where status <> 'reconnecting' or updated_at < '${since}'`,
      ) === '0',
  );
const now = () => sql('select now()');
const callStarted = (id) =>
  until(
    `the flow of the call ${id}`,
    60_000,
    () =>
      sql(
        `select status || ' ' || coalesce(reason, '') from bot_webhook_calls where id = '${id}'`,
      ).trim() === 'started',
  );

async function main() {
  step(`Install ${FROM} from its published images`);
  // of a run that was stopped: init refuses a name that has data
  run(
    'docker',
    ['compose', '-p', PROJECT, '-f', '-', 'down', '-v', '--remove-orphans', '--timeout', '5'],
    {
      input:
        'services: { none: { image: none } }\nvolumes: { pgdata: {}, redisdata: {}, s3data: {} }\n',
    },
  );
  if (PULL_FROM !== 'no') run('docker', ['pull', '-q', `${PREFIX}api:${FROM}`]);
  run('bash', ['-ec', `docker run --rm "${PREFIX}api:${FROM}" tar -c -C /install . | tar -x`]);
  writeFileSync(
    join(dir, 'docker-compose.override.yml'),
    `services:
  s3: { environment: { S3_VOLUME_SIZE_MB: "64" }, ports: ["127.0.0.1::8333"] }
  postgres: { ports: ["127.0.0.1::5432"] }
  wa-gateway: { extra_hosts: ["web.whatsapp.com:127.0.0.1"] }
`,
  );
  install(['init', FROM, PROJECT], PULL_FROM);
  install(['start'], PULL_FROM);

  step('Fill it');
  // the gateway would switch off numbers without a session
  compose('stop', 'wa-gateway');
  const port = (service, inside) => compose('port', service, String(inside)).trim();
  const seedEnv = {
    DATABASE_OWNER_URL: `postgres://superbaileys:${setting('POSTGRES_PASSWORD')}@${port('postgres', 5432)}/superbaileys`,
    APP_SECRET: setting('APP_SECRET'),
  };
  const tsx = (file, env = {}) =>
    JSON.parse(
      run('node', ['--import', 'tsx', file], { cwd: join(OLD, 'e2e'), env: { ...seedEnv, ...env } })
        .trim()
        .split('\n')
        .pop(),
    );
  const seeded = tsx('seed.ts');
  const known = tsx(join(import.meta.dirname, 'update-seed.mjs'));
  const { password, tables } = known;
  searchPath = known.searchPath;
  let since = now();
  compose('start', 'wa-gateway');
  await numbersTaken(since);

  const people = sql('select email from users order by email').split('\n');
  let call;
  let number;
  for (const email of people) {
    call = await signIn(email, password);
    number = (await call('/numbers')).find((n) => n.canManage);
    if (number) break;
  }
  if (!number) throw new Error('nobody in the seed manages a number');
  const talk = seeded.historyConversationId;
  const [contact, phone] = sql(
    `select c.id || ' ' || c.phone from conversations t join contacts c on c.id = t.contact_id where t.id = '${talk}'`,
  ).split(' ');
  await call('/deals', 'POST', { contactId: contact, title: 'Update test', valueCents: 12_345 });
  // a stored file, in the place where the seed says that it is
  const [voice, key] = sql(
    "select id || ' ' || (payload->'media'->>'key') from messages where payload->'media'->>'status' = 'stored' order by id limit 1",
  ).split(' ');
  const file = randomBytes(9000);
  writeFileSync(join(dir, 'file'), file);
  const s3 = `http://${port('s3', 8333)}/superbaileys/${key}`;
  run(
    'curl',
    [
      '-sS',
      '--fail-with-body',
      '--aws-sigv4',
      'aws:amz:us-east-1:s3',
      '-K',
      '-',
      '-T',
      join(dir, 'file'),
      s3,
    ],
    {
      input: `user = "${setting('S3_ACCESS_KEY')}:${setting('S3_SECRET_KEY')}"`,
    },
  );
  const flow = await call('/bot-agents', 'POST', { ...tenantOf(number), name: 'Update test' });
  await call(`/bot-agents/${flow.id}`, 'PATCH', {
    active: true,
    flow: { version: 2, start: 'end', steps: { end: { type: 'end', text: GREETING } } },
  });
  const hook = await call(`/bot-agents/${flow.id}/webhooks`, 'POST', {
    name: 'Update test',
    numberId: number.id,
  });
  const ring = async () => {
    const r = await ask(`/api/hooks/${hook.id}/${hook.secret}`, {
      method: 'POST',
      // the same body twice is taken for a repeat of one call
      body: JSON.stringify({ phone, order: randomBytes(4).toString('hex') }),
    });
    if (r.status !== 202) throw new Error(`the webhook answers HTTP ${r.status}`);
    return (await r.json()).id;
  };

  step('Note what is there');
  const keeps = async () => {
    call = await signIn(call.email, password);
    const got = await call(`/messages/${voice}/media`, 'GET', null, (r) => r.arrayBuffer());
    if (!Buffer.from(got).equals(file)) throw new Error('the stored file has other bytes');
    const address = await call(`/bot-webhooks/${hook.id}/address`);
    if (address.secret !== hook.secret) throw new Error('the address of the webhook is another');
    console.log('the stored file and the address of the webhook are the same');
  };
  await keeps();
  const seen = await look(people, password, contact);
  const samePanel = async () =>
    check('what each person sees', compareSeen(seen, await look(people, password, contact)));
  // this call waits in the queue while the versions change
  compose('stop', 'worker');
  const waiting = await ring();
  compose('stop', ...APPS);
  const empty = tsx(join(import.meta.dirname, 'update-fill.mjs'), {
    KNOWN: JSON.stringify(known),
  });
  for (const [table, why] of empty) note(`not compared, ${table} is empty: ${why}`);
  const rows = asUsed(readRows(tables), tables);
  const sameRows = (from, ignore) => {
    const r = compareRows(rows, readRows(tables), { accepted, from, ignore });
    check('rows', r);
    for (const a of r.used)
      note(
        `accepted: ${a.version ?? 'any version'} ${a.kind} ${a.table}${a.column ? `.${a.column}` : ''}, ${a.reason}`,
      );
  };

  step(`Update to ${VERSION}`);
  since = now();
  const backup = /^Backup: (\S+)$/m.exec(install(['update', VERSION, '--yes'], 'no'))?.[1];
  if (!backup) throw new Error('the update names no backup');
  await healthy(VERSION);
  await everyCheck([
    () => numbersTaken(since),
    async () => {
      await callStarted(waiting);
      await callStarted(await ring());
      const said = sql(
        `select count(*) from messages where conversation_id = '${talk}' and text = '${GREETING}'`,
      );
      if (said !== '2') throw new Error(`the flow wrote ${said} messages for 2 calls`);
      console.log('the call that waited in the queue started its flow, and so did a new one');
    },
    keeps,
    samePanel,
    // the call that waited, and the conversation where its flow talks
    () => sameRows(FROM, [waiting, talk]),
  ]);

  step(`Go back to ${FROM}`);
  since = now();
  install(['restore', backup], 'no');
  await healthy(FROM);
  await everyCheck([() => numbersTaken(since), keeps, samePanel, () => sameRows(null, [waiting])]);
}

let code = 1;
try {
  await main();
  note(`${FROM} updates to ${VERSION} with its data, and goes back`);
  code = 0;
} catch (err) {
  for (const args of [
    ['ps', '-a'],
    ['logs', '--tail', '40', ...APPS],
  ]) {
    console.log(spawnSync('docker', ['compose', ...args], { cwd: dir, encoding: 'utf8' }).stdout);
  }
  console.log(`\nThe update from ${FROM} to ${VERSION} failed. ${err.stack}`);
  console.log(`::error::${`${FROM} to ${VERSION}: ${err.message}`.replaceAll('\n', '%0A')}`);
} finally {
  spawnSync('docker', ['compose', 'down', '-v', '--timeout', '5'], { cwd: dir });
  rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
