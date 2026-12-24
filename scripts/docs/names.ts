/**
 * One name for one thing (118-workspaces-only criterion 18, AD-139): what groups numbers, contacts
 * and people is a workspace, and nothing is above it but the platform. Finds the names it had
 * before, in every tracked file.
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

export function oldNames(file: string, text: string): string[] {
  if (FILES.some(([path]) => path.test(file))) return [];
  return text
    .split('\n')
    .flatMap((line, i) =>
      OLD.test(line) && !LINES.test(line) ? [`${file}:${i + 1}: ${line.trim().slice(0, 120)}`] : [],
    );
}
