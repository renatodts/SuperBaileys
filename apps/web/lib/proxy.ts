/** Request headers passed to the api; everything else (host, origin, x-forwarded-*) is dropped. */
const PASS_REQUEST = [
  'cookie',
  'content-type',
  'x-sb-csrf',
  'x-sb-names',
  'accept',
  'last-event-id',
  'range',
];
/**
 * A webhook's sender chooses its signature header (51-http-integrations criterion 23), so `/hooks/*`
 * passes every header but the session's, the connection's and the ones only a proxy may set.
 */
const HOOK_DROP =
  /^(cookie|host|origin|referer|connection|keep-alive|transfer-encoding|te|trailer|upgrade|content-length|content-encoding|accept-encoding|expect|forwarded|via|x-real-ip|x-sb-.*|x-forwarded-.*|proxy-.*)$/;
/** What a store signs its messages with; its address is contract (71-store-orders door 3). */
const STORE_EVENT = ['webhook-id', 'webhook-timestamp', 'webhook-signature'];
const isStoreEvent = (path: string[]) =>
  path.length === 3 && path[0] === 'stores' && path[2] === 'events';
/** The store reads what changed with its own key; its address is contract (72-store-contacts door 3). */
const STORE_FEED = ['authorization', 'accept'];
const isStoreFeed = (method: string, path: string[]) =>
  method === 'GET' && path.length === 3 && path[0] === 'stores' && path[2] === 'changes';
const PASS_RESPONSE = [
  'content-type',
  'set-cookie',
  'cache-control',
  'x-accel-buffering',
  // media (04-inbox-media criterion 13)
  'content-length',
  'content-range',
  'accept-ranges',
  'content-disposition',
  'x-content-type-options',
  'content-security-policy',
];

/** Extra attempts when the api cannot be reached at all (AD-030), and the pause between them. */
const RETRIES = 3;
const RETRY_DELAY_MS = 300;

/**
 * Forwards one `/api/*` request to the api (AD-017). `x-forwarded-for` and `x-forwarded-proto`
 * are rebuilt here from what reached the web app, never copied blindly from the client beyond
 * the first hop the deployment's own reverse proxy added.
 */
export async function forward(
  req: Request,
  path: string[],
  apiUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  // `/internal/*` is for services beside the api, never for browsers (52-agency-domains).
  if (path[0] === 'internal' || path.some((p) => p === '.' || p === '..' || p.includes('/'))) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  const incoming = new URL(req.url);
  const target = new URL(`${apiUrl.replace(/\/$/, '')}/${path.map(encodeURIComponent).join('/')}`);
  target.search = incoming.search;
  const headers = new Headers();
  if (path[0] === 'hooks') {
    for (const [name, value] of req.headers) if (!HOOK_DROP.test(name)) headers.set(name, value);
  } else {
    const pass = isStoreEvent(path)
      ? STORE_EVENT
      : isStoreFeed(req.method, path)
        ? STORE_FEED
        : PASS_REQUEST;
    for (const name of pass) {
      const value = req.headers.get(name);
      if (value) headers.set(name, value);
    }
  }
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) headers.set('x-forwarded-for', fwd.split(',')[0]?.trim() ?? '');
  // 06-white-label criterion 25: the host the browser used decides the workspace's brand and pin.
  const host = req.headers.get('host')?.replace(/:\d+$/, '').toLowerCase();
  if (host) headers.set('x-forwarded-host', host);
  const proto = req.headers.get('x-forwarded-proto') ?? incoming.protocol.replace(':', '');
  headers.set('x-forwarded-proto', proto.split(',')[0]?.trim() ?? 'http');
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const body = hasBody ? await req.arrayBuffer() : undefined;
  // During a rolling deploy (AD-030) the old api stops listening a moment before Docker drops it
  // from the `api` name, so a failed fetch is retried a few times: the next attempt usually
  // reaches the new container.
  let res: Response | undefined;
  for (let attempt = 0; !res; attempt++) {
    try {
      res = await fetchImpl(target, {
        method: req.method,
        headers,
        body,
        redirect: 'manual',
        cache: 'no-store',
        signal: req.signal,
      });
    } catch (err) {
      // A write is retried only when the connection was refused, so it never ran twice.
      const refused = (err as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED';
      if (attempt >= RETRIES || req.signal.aborted || (hasBody && !refused)) {
        return Response.json({ error: 'api_unreachable' }, { status: 502 });
      }
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
  }
  const out = new Headers();
  for (const name of PASS_RESPONSE) {
    if (name === 'set-cookie') {
      for (const c of res.headers.getSetCookie()) out.append('set-cookie', c);
      continue;
    }
    const value = res.headers.get(name);
    if (value) out.set(name, value);
  }
  return new Response(res.body, { status: res.status, headers: out });
}
