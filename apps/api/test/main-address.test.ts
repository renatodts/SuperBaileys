import type { Redis } from 'ioredis';
import { expect, it } from 'vitest';
import { mainAddress, rememberMainAddress } from '../src/main-address.js';

// Redis that is down keeps the command waiting, it does not refuse it (123-settings-order review, high)
const redis = {
  get: () => new Promise(() => {}),
  set: () => new Promise(() => {}),
} as never as Redis;

it('a Redis that never answers does not hold the page', async () => {
  const db = {} as never;
  const req = {
    headers: { 'x-forwarded-host': 'panel.example.com', 'x-forwarded-proto': 'https' },
  } as never;
  expect(await mainAddress({ db, redis })).toBeNull();
  await rememberMainAddress({ ownerDb: db, redis }, req);
}, 3000);
