// CI only (the `e2e` job of ci.yml, AD-040): reads the Playwright JSON reports, one for each project, and names the tests
// that passed only on their retry, as a warning annotation and in the job summary. It never fails
// the job: a flaky test passed, and a red test already failed the step before this one.
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const results = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '.results');

/** Titles of the tests whose status is `flaky`, as "[project] file › title". */
export function flakyTitles(json) {
  const out = [];
  const walk = (suite, path) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        if (t.status === 'flaky') {
          out.push(`[${t.projectName}] ${[...path, spec.title].filter(Boolean).join(' › ')}`);
        }
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...path, child.title]);
  };
  for (const s of json.suites ?? []) walk(s, [s.title]);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const reports = existsSync(results)
    ? readdirSync(results).filter((f) => f.endsWith('.json'))
    : [];
  if (reports.length === 0) {
    console.log(`ci-summary: no report in ${results}`);
    process.exit(0);
  }
  const flaky = reports.flatMap((f) =>
    flakyTitles(JSON.parse(readFileSync(join(results, f), 'utf8'))),
  );
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (flaky.length === 0) {
    console.log('ci-summary: no flaky browser tests');
    if (summary) appendFileSync(summary, '### Browser tests\n\nNo flaky tests.\n');
    process.exit(0);
  }
  console.log(`::warning::Flaky browser tests: ${flaky.length}`);
  if (summary) {
    appendFileSync(
      summary,
      `### Browser tests\n\nFlaky browser tests: ${flaky.length} (passed only on the retry)\n\n${flaky
        .map((t) => `- ${t}`)
        .join('\n')}\n`,
    );
  }
  for (const t of flaky) console.log(`ci-summary: flaky ${t}`);
}
