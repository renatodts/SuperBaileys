/** Request headers passed to the api; everything else (host, origin, x-forwarded-*) is dropped. */
const PASS_REQUEST = ['cookie', 'content-type', 'x-sb-csrf', 'accept', 'last-event-id', 'range'];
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
  if (path.some((p) => p === '..' || p.includes('/'))) {
    return Response.json({ error: 'not_found' }, { status: 404 });
  }
  const incoming = new URL(req.url);
  const target = new URL(`${apiUrl.replace(/\/$/, '')}/${path.map(encodeURIComponent).join('/')}`);
  target.search = incoming.search;
  const headers = new Headers();
  for (const name of PASS_REQUEST) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) headers.set('x-forwarded-for', fwd.split(',')[0]?.trim() ?? '');
  // 06-white-label criterion 25: the host the browser used decides the agency's brand and pin.
  const host = req.headers.get('host')?.replace(/:\d+$/, '').toLowerCase();
  if (host) headers.set('x-forwarded-host', host);
  const proto = req.headers.get('x-forwarded-proto') ?? incoming.protocol.replace(':', '');
  headers.set('x-forwarded-proto', proto.split(',')[0]?.trim() ?? 'http');
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  let res: Response;
  try {
    res = await fetchImpl(target, {
      method: req.method,
      headers,
      body: hasBody ? await req.arrayBuffer() : undefined,
      redirect: 'manual',
      cache: 'no-store',
      signal: req.signal,
    });
  } catch {
    return Response.json({ error: 'api_unreachable' }, { status: 502 });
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
