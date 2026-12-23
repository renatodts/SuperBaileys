// The results of `pnpm compat:check`.
//   files <dir>               the test files with a failure, `<suite> <file>` a line
//   result <dir> <exceptions> compares what failed with the written exceptions, `<suite> | <test>` a line
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SUITES = ['db', 'api', 'worker', 'gateway'];
const [mode, dir, exceptionsFile] = process.argv.slice(2);

const read = (name) => {
  const file = join(dir, `${name}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
};

/** Failed tests of a run. A file that stops before its tests, as in a failed `beforeAll`, counts as one. */
function failures(suite, run) {
  const found = [];
  for (const f of run?.testResults ?? []) {
    const broken = f.assertionResults.filter((t) => t.status === 'failed');
    for (const t of broken) found.push({ file: f.name, test: `${suite} | ${t.fullName}` });
    if (f.status === 'failed' && broken.length === 0)
      found.push({ file: f.name, test: `${suite} | file ${f.name}` });
  }
  return found;
}

if (mode === 'files') {
  for (const suite of SUITES)
    for (const file of new Set(failures(suite, read(suite)).map((f) => f.file)))
      console.log(`${suite} ${file}`);
  process.exit(0);
}

const expected = new Set(
  readFileSync(exceptionsFile, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#')),
);
let bad = false;
let total = 0;
const failed = new Set();
for (const suite of SUITES) {
  const run = read(suite);
  if (!run || run.numPassedTests === 0) {
    console.error(`${suite}: no test passed, see ${join(dir, `${suite}.log`)}`);
    bad = true;
    continue;
  }
  total += run.numTotalTests;
  const first = failures(suite, run);
  if (first.length === 0) continue;
  // Four suites at once make tests that measure time fail now and then: what counts fails alone too.
  const second = read(`${suite}-again`);
  const again = second ? new Set(failures(suite, second).map((f) => f.test)) : null;
  for (const { test } of first) {
    if (!again || again.has(test)) failed.add(test);
    else console.log(`failed once, passed alone: ${test}`);
  }
}
for (const f of failed) {
  if (expected.has(f)) continue;
  console.error(`failed: ${f}`);
  bad = true;
}
for (const e of expected) if (!failed.has(e)) console.log(`passed, take it off the list: ${e}`);
console.log(`${total} tests, ${failed.size} failed, ${expected.size} expected to`);
process.exit(bad ? 1 : 0);
