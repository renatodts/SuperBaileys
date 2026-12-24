/**
 * One name for one thing (118-workspaces-only criterion 18, AD-139): what groups numbers, contacts
 * and people is a workspace, and nothing is above it but the platform. Finds the names it had
 * before, in every tracked file. The same for what was called an inbox queue, below.
 */
const OLD = /agenc(?:y|ies)|compan(?:y|ies)/i;

/** Where the old words stay in whole files, and why. */
const FILES: [RegExp, string][] = [
  [
    /^\.specs\/(?!ui-guidelines\.md)|^CHANGELOG\.md$|^docs\/decisions\.md$/,
    'the past, as it was decided',
  ],
  [/^packages\/db\/migrations\//, 'migrations that already ran'],
  [/^docs\/privacy(\/|\.md$)/, 'the business that answers by law'],
  [/^scripts\/(compat|docs)\//, 'the suites of v0.1.0, and this check'],
  [/legacy-(names|organizations)/, 'what v0.1.0 still needs, deleted in the version after'],
  [
    /^apps\/api\/(src\/cli\/accounts-commands|test\/(accounts|branding|workspace-domain)-(api|cli)\.test)\.ts$|^apps\/web\/next\.config\.ts$/,
    'old commands, pages, links and domains that still work',
  ],
  // the database keeps the organizations of v0.1.0 for one version; these read or test them
  [/^packages\/db\/src\/(auth|branding|mode|rls-coverage|roles|schema|tenant)\.ts$/, 'old columns'],
  [
    /^packages\/db\/test\/(accounts|branding|default-org|helpers|migrate|mode|tenant|workspace-brand|workspace-domains)(\.test)?\.ts$/,
    'the same, in tests',
  ],
  [
    /^apps\/web\/(lib|test)\/(accounts|brand)(\.test)?\.ts$/,
    'sentences of old rows of the activity log',
  ],
  [/^apps\/web\/lib\/i18n\/(en|pt)\/(accounts|mode)\.ts$/, 'the same, in both languages'],
];

/** Lines that are right anywhere: v0.1.0 itself, a spec's folder, a domain, a real business. */
const LINES =
  /v0\.1\.0|v010|\b(52-agency-domains|80-company-brand|86-agency-first-company)\b|company\.com|companyId|agencyId|dailyPerCompany|\/settings\/agency|'agency'|agencyAddress|says organization or agency|`agency_id`\)|\['agency_id'|--agency|'companies' }|companies: \['workspace'|sb:company|Shipping company|WhatsApp account write|[Ss]ome companies hide|asks (the|a) company to|the company's law/;

/**
 * A department was an inbox queue (124-departments, AD-145). Job queues are still queues, so only
 * what can be nothing else is looked for: the names it had in the code, the api and the texts.
 */
const OLD_QUEUE =
  /\binbox queues?\b|\b(?:dropped)?[qQ]ueue(?:Ids?|Members|Bot(?!Read)\w*|Hold|SkipUserId|Name|Gone|View|Input|Entry|Filter|Select|sAdmin)\b|\b(?:list|create|update|delete|moveTo|setNumber|distribute)Queues?\b|(?:invalid|missing)_queue\b|['"`]\/queues\b|\/queue['"`]|\btype: 'queue'|\b(?:[Tt]ransfer|[Rr]eturn) to (?:the )?queue\b|\b(?:waiting queue|queue bots?|queue's (?:own )?bot|[Mm]y queues|[Nn]o queue)\b/;
const WAS = /called an inbox queue|as inbox queues|is an inbox queue in what v0\.1\.0/;
/** The Portuguese word, in the panel's texts; what waits to sync is a queue. */
const FILA = /\bfilas?\b(?! de sincroniza)/i;
const PT = /^apps\/web\/lib\/i18n\/pt\/|^packages\/bot-engine\/src\/builder/;
/** Where the words of before stay for the departments, and why. */
const QUEUE_FILES: [RegExp, string][] = [
  ...FILES.slice(0, 2),
  [/^scripts\/(compat|docs)\//, 'the suites of v0.1.0, and this check'],
  [/legacy-(names|departments)|^packages\/db\/test\/stored-names/, 'what v0.1.0 reads and sends'],
  [
    /^apps\/(api\/test\/bot-api|web\/test\/builder)\.test\.ts$/,
    'a page of v0.1.0, and what it kept, in a test',
  ],
];

const lines = (file: string, text: string, is: (line: string) => boolean): string[] =>
  text
    .split('\n')
    .flatMap((line, i) => (is(line) ? [`${file}:${i + 1}: ${line.trim().slice(0, 120)}`] : []));

export function oldNames(file: string, text: string): string[] {
  return [
    ...(FILES.some(([path]) => path.test(file))
      ? []
      : lines(file, text, (l) => OLD.test(l) && !LINES.test(l))),
    ...(QUEUE_FILES.some(([path]) => path.test(file))
      ? []
      : lines(file, text, (l) => {
          // a spec's folder keeps its name
          const said = l.replace(/\b\d+-[\w-]+/g, '');
          return (OLD_QUEUE.test(said) && !WAS.test(said)) || (PT.test(file) && FILA.test(said));
        })),
  ];
}
