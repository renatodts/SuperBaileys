// The page's one live stream, `GET /api/events` (AD-016). Every part of the screen listens to the
// same one: over HTTP/1.1 a browser opens at most six connections to a host, so a stream for each
// part would leave none for the requests (61-crm-tools).

export interface RealtimeListener {
  /** A `change` event, parsed. */
  event: (data: unknown) => void;
  /** The stream is back after a drop: refetch what may have changed meanwhile. */
  reconnect: () => void;
}

const listeners = new Set<RealtimeListener>();
let source: EventSource | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let opened = false;
let retryMs = 1000;

/** One listener that fails must not silence the others. */
function each(fn: (l: RealtimeListener) => void) {
  for (const l of [...listeners]) {
    try {
      fn(l);
    } catch {
      // the listener's own problem
    }
  }
}

function open() {
  const es = new EventSource('/api/events');
  source = es;
  es.addEventListener('change', (msg) => {
    let data: unknown;
    try {
      data = JSON.parse((msg as MessageEvent).data);
    } catch {
      return; // ignore a malformed event
    }
    each((l) => l.event(data));
  });
  es.onopen = () => {
    if (opened) each((l) => l.reconnect());
    opened = true;
    retryMs = 1000;
  };
  // The browser retries a dropped stream by itself, but gives up for good after an error
  // answer (a 502 while the api is being replaced, AD-030): open a new one, with backoff.
  es.onerror = () => {
    if (es !== source || es.readyState !== EventSource.CLOSED) return;
    timer = setTimeout(open, retryMs);
    retryMs = Math.min(retryMs * 2, 30_000);
  };
}

/** Listens until the returned function is called; the last one to leave closes the stream. */
export function listenRealtime(listener: RealtimeListener): () => void {
  listeners.add(listener);
  if (listeners.size === 1) open();
  return () => {
    if (!listeners.delete(listener) || listeners.size > 0) return;
    if (timer) clearTimeout(timer);
    source?.close();
    source = undefined;
    timer = undefined;
    opened = false;
    retryMs = 1000;
  };
}
