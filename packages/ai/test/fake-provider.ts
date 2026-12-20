import http from 'node:http';
import type { AddressInfo } from 'node:net';

// A fake OpenAI-compatible provider for tests: records every request and answers with whatever
// the test sets.

export interface Recorded {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export interface Reply {
  status?: number;
  json?: unknown;
  text?: string;
  delayMs?: number;
  headers?: Record<string, string>;
}

export interface FakeProvider {
  url: string;
  requests: Recorded[];
  /** Answer for a path (`/models`, `/chat/completions`); default answers succeed. */
  on: (path: string, reply: Reply | ((r: Recorded) => Reply)) => void;
  /** Back to the default answer for a path. */
  reset: (path: string) => void;
  close: () => Promise<void>;
  inFlight: () => number;
  maxInFlight: () => number;
}

export async function startFakeProvider(): Promise<FakeProvider> {
  const requests: Recorded[] = [];
  const replies = new Map<string, Reply | ((r: Recorded) => Reply)>();
  let current = 0;
  let max = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      current++;
      max = Math.max(max, current);
      const rec: Recorded = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body,
      };
      requests.push(rec);
      const path = (req.url ?? '').replace(/^\/v1/, '');
      const r = replies.get(path);
      const reply: Reply = typeof r === 'function' ? r(rec) : (r ?? defaultReply(path));
      setTimeout(() => {
        current--;
        res.writeHead(reply.status ?? 200, {
          'content-type': 'application/json',
          ...reply.headers,
        });
        res.end(reply.text ?? JSON.stringify(reply.json ?? {}));
      }, reply.delayMs ?? 0);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    on: (path, reply) => replies.set(path, reply),
    reset: (path) => replies.delete(path),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
    inFlight: () => current,
    maxInFlight: () => max,
  };
}

function defaultReply(path: string): Reply {
  if (path === '/models')
    return { json: { object: 'list', data: [{ id: 'b-model' }, { id: 'a-model' }] } };
  return {
    json: {
      choices: [
        { index: 0, message: { role: 'assistant', content: 'Olá!' }, finish_reason: 'stop' },
      ],
      usage: { prompt_tokens: 12, completion_tokens: 3 },
    },
  };
}
