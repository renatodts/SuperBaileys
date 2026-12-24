'use client';

import { withDepartmentNames } from '@superbaileys/bot-engine/legacy-departments';
import { skeletonsSettled } from '@superbaileys/ui';
import { NAMES } from './names';

/** Browser-side calls to the api through the web proxy, always with the CSRF header (AD-017). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    readonly body: Record<string, unknown>,
  ) {
    super(code ?? `http ${status}`);
  }
}

/** In this version's names, also when the proxy of v0.1.0 passed the request on (124-departments). */
const answerOf = async (res: Response) =>
  withDepartmentNames(await res.json().catch(() => ({}))) as Record<string, unknown>;

export async function api<T>(
  path: string,
  /** `keepalive`: it arrives even when the person leaves the page at once. */
  init: { method?: string; body?: unknown; keepalive?: boolean } = {},
): Promise<T> {
  // what is read takes the place of a skeleton, which on a new page or tab stays for a moment (AD-119); a failure too
  const settled = async () => {
    if ((init.method ?? 'GET') === 'GET') await skeletonsSettled();
  };
  const res = await fetch(`/api${path}`, {
    method: init.method ?? 'GET',
    headers: {
      ...NAMES,
      'x-sb-csrf': '1',
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
    keepalive: init.keepalive,
  }).catch(async (err: unknown) => {
    await settled();
    throw err;
  });
  if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/login')) {
    window.location.href = '/login';
  }
  if (res.status === 204) return undefined as T;
  const body = await answerOf(res);
  await settled();
  if (!res.ok) throw new ApiError(res.status, body.error as string | undefined, body);
  return body as T;
}

/** Asks for a file with a POST and hands it to the browser's downloads; returns its size. */
export async function downloadFile(path: string, body: unknown, name: string): Promise<number> {
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    headers: { ...NAMES, 'x-sb-csrf': '1', 'content-type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (res.status === 401) window.location.href = '/login';
  if (!res.ok) {
    const problem = await answerOf(res);
    throw new ApiError(res.status, problem.error as string | undefined, problem);
  }
  const file = await res.blob();
  saveFile(file, name);
  return file.size;
}

/** A text made in the browser, as a file. */
export const saveText = (text: string, name: string) =>
  saveFile(new Blob([text], { type: 'text/markdown;charset=utf-8' }), name);

function saveFile(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Sends a file as the raw request body (04-inbox-media `POST /conversations/:id/media`). */
export async function uploadFile<T>(
  path: string,
  file: Blob,
  query: Record<string, string>,
  method: 'POST' | 'PUT' = 'POST',
): Promise<T> {
  const qs = new URLSearchParams(query).toString();
  const res = await fetch(`/api${path}${qs ? `?${qs}` : ''}`, {
    method,
    headers: {
      ...NAMES,
      'x-sb-csrf': '1',
      'content-type': file.type || 'application/octet-stream',
    },
    body: file,
    cache: 'no-store',
  });
  if (res.status === 401 && typeof window !== 'undefined') window.location.href = '/login';
  const body = await answerOf(res);
  if (!res.ok) throw new ApiError(res.status, body.error as string | undefined, body);
  return body as T;
}
