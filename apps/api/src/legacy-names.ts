import type { FastifyInstance, FastifyRequest } from 'fastify';

// The page of v0.1.0 stays up beside this api while an update runs, and in tabs left open: the names
// it knows (118-workspaces-only criteria 19 and 23). The version after deletes this file.

/** This version's page sends it, with the value below; a request without it is of a page of v0.1.0. */
const NAMES_HEADER = 'x-sb-names';
const NAMES = '2';

/** What the panel's requests and answers call by another name in v0.1.0. */
const OLD_KEYS: Record<string, string> = {
  workspaceId: 'companyId',
  workspaceIds: 'companyIds',
  workspace: 'company',
  workspaces: 'companies',
  workspaceName: 'companyName',
  workspaceAiAutofill: 'companyAiAutofill',
  dailyPerWorkspace: 'dailyPerCompany',
  searchDailyPerWorkspace: 'searchDailyPerCompany',
  monthlyTokensPerWorkspace: 'monthlyTokensPerCompany',
  monthlyAudioMinutesPerWorkspace: 'monthlyAudioMinutesPerCompany',
};
const NEW_KEYS = Object.fromEntries(Object.entries(OLD_KEYS).map(([now, old]) => [old, now]));
const OLD_ERRORS: Record<string, string> = {
  workspace_active: 'company_active',
  workspace_archived: 'company_archived',
  mode_single_workspace: 'mode_single_company',
};
/** What a person or a flow names: a field called `workspace` stays as it is. */
const FREE = new Set([
  'fields',
  'flow',
  'values',
  'variables',
  'vars',
  'args',
  'input',
  'schema',
  'inputSchema',
  'headers',
  'sample',
]);

type Plain = Record<string, unknown>;
const isPlain = (v: unknown): v is Plain =>
  !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

/** `/companies/…` and `?companyId=` of an address; only the panel's own routes have them. */
export function newAddress(url: string): string {
  if (!url.includes('compan')) return url;
  const [path = '', ...query] = url.split('?');
  const to = path
    .replace(/^(\/account)?\/companies(?=\/|$)/, '$1/workspaces')
    .replace(/^\/branding\/logo\/company\//, '/branding/logo/workspace/');
  if (query.length === 0) return to;
  // a webhook's query belongs to who sends it, a store's to its contract
  const outside = /^\/(hooks|internal)\/|^\/stores\/[^/]+\/(events|changes)$/.test(path);
  const search = query.join('?');
  return `${to}?${outside ? search : search.replace(/(^|&)companyId=/g, '$1workspaceId=')}`;
}

/** The body of an old page in this version's names: its own keys and the ones of the search's settings. */
function newBody(body: unknown): unknown {
  if (!isPlain(body)) return body;
  return Object.fromEntries(
    Object.entries(body).map(([k, v]) => [NEW_KEYS[k] ?? k, k === 'search' ? newBody(v) : v]),
  );
}

/** An answer with the old names beside the new ones, so a page of either version reads it. */
export function withOldNames(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withOldNames);
  if (!isPlain(v)) return v;
  const out: Plain = {};
  for (const [k, value] of Object.entries(v)) {
    const said = FREE.has(k) ? value : withOldNames(value);
    out[k] = said;
    const old = Object.hasOwn(OLD_KEYS, k) ? OLD_KEYS[k] : undefined;
    if (old && !Object.hasOwn(v, old)) out[old] = said;
    // the activity log: the old page has a sentence for each of these
    if (k === 'action' && typeof value === 'string')
      out[k] = value.replace(/^workspace\./, 'company.');
  }
  return out;
}

/** An error's body has its code: an old page words the ones it knows. */
function oldAnswer(payload: unknown): unknown {
  const said = withOldNames(payload);
  if (!isPlain(said) || typeof said.error !== 'string') return said;
  return { ...said, error: OLD_ERRORS[said.error] ?? said.error };
}

const ofOldPage = (req: FastifyRequest) =>
  req.headers[NAMES_HEADER] !== NAMES &&
  !/^\/(hooks|internal|health|stores\/[^/]+\/(events|changes))\b/.test(req.url);

/** Before the routes: `newAddress` runs in the server's `rewriteUrl`. */
export function speakOldNames(app: FastifyInstance): void {
  app.addHook('preValidation', async (req) => {
    if (ofOldPage(req)) req.body = newBody(req.body);
  });
  app.addHook('preSerialization', async (req, _reply, payload) =>
    ofOldPage(req) ? oldAnswer(payload) : payload,
  );
}

/**
 * What v0.1.0 needs in `/me` besides what is there now. One organization holds everything the person
 * has, so its picker stays away, and nobody runs it: what a master did there is refused by this api.
 */
export function oldMe(workspaces: readonly { id: string; name: string }[]) {
  const [first] = workspaces;
  return {
    agencies: first ? [{ id: first.id, name: first.name, isMaster: false }] : [],
    activeAgencyId: first?.id ?? null,
    isMaster: false,
  };
}
