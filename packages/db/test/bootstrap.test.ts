import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrapSuperAdmin } from '../src/bootstrap.js';
import { createDb } from '../src/client.js';
import { hashPassword, verifyPassword } from '../src/password.js';
import { users } from '../src/schema.js';
import { createTestDatabase, type TestDatabase } from './helpers.js';

const dbs: TestDatabase[] = [];
afterEach(async () => {
  for (const db of dbs.splice(0)) await db.drop();
});

async function fresh() {
  const tdb = await createTestDatabase();
  dbs.push(tdb);
  const handle = createDb(tdb.ownerUrl, { max: 4 });
  return { tdb, handle };
}

describe('password hashing (criterion 14)', () => {
  it('uses the documented scrypt format and verifies in both directions', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('wrong horse battery', hash)).toBe(false);
  });

  it('salts each hash', async () => {
    expect(await hashPassword('same password!')).not.toBe(await hashPassword('same password!'));
  });

  it('treats a tampered or malformed hash as a mismatch', async () => {
    const hash = await hashPassword('correct horse battery');
    const parts = hash.split('$');
    const last = parts[5] ?? '';
    parts[5] = (last[0] === 'A' ? 'B' : 'A') + last.slice(1);
    expect(await verifyPassword('correct horse battery', parts.join('$'))).toBe(false);
    expect(await verifyPassword('correct horse battery', 'garbage')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$99999999$8$1$AAAA$AAAA')).toBe(false);
  });
});

describe('bootstrapSuperAdmin (criteria 13, 15, 16)', () => {
  it('creates one super-admin with a lower-cased email and a scrypt hash', async () => {
    const { handle } = await fresh();
    try {
      const result = await bootstrapSuperAdmin(handle.db, {
        email: ' Admin@Example.COM ',
        password: 'a-long-password',
      });
      expect(result).toBe('created');
      const rows = await handle.db.select().from(users);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.email).toBe('admin@example.com');
      expect(rows[0]?.isSuperAdmin).toBe(true);
      expect(rows[0]?.passwordHash.startsWith('scrypt$')).toBe(true);
      expect(rows[0]?.passwordHash).not.toContain('a-long-password');
      expect(await verifyPassword('a-long-password', rows[0]?.passwordHash ?? '')).toBe(true);
    } finally {
      await handle.close();
    }
  });

  it('changes nothing when a super-admin exists, even with different env', async () => {
    const { handle } = await fresh();
    try {
      await bootstrapSuperAdmin(handle.db, { email: 'a@example.com', password: 'first-password' });
      const before = await handle.db.select().from(users);
      const again = await bootstrapSuperAdmin(handle.db, {
        email: 'b@example.com',
        password: 'second-password',
      });
      expect(again).toBe('exists');
      expect(await handle.db.select().from(users)).toEqual(before);
    } finally {
      await handle.close();
    }
  });

  it('creates exactly one when two boots race', async () => {
    const { tdb, handle } = await fresh();
    const other = createDb(tdb.ownerUrl, { max: 2 });
    try {
      const results = await Promise.all([
        bootstrapSuperAdmin(handle.db, { email: 'a@example.com', password: 'first-password' }),
        bootstrapSuperAdmin(other.db, { email: 'b@example.com', password: 'second-password' }),
      ]);
      expect(results.sort()).toEqual(['created', 'exists']);
      const admins = await handle.db.select().from(users).where(eq(users.isSuperAdmin, true));
      expect(admins).toHaveLength(1);
    } finally {
      await other.close();
      await handle.close();
    }
  });

  it('skips when email or password is unset', async () => {
    const { handle } = await fresh();
    try {
      expect(await bootstrapSuperAdmin(handle.db, { email: 'a@example.com' })).toBe('skipped');
      expect(await bootstrapSuperAdmin(handle.db, { password: 'a-long-password' })).toBe('skipped');
      expect(await handle.db.select().from(users)).toHaveLength(0);
    } finally {
      await handle.close();
    }
  });

  it('refuses a password shorter than 12 characters', async () => {
    const { handle } = await fresh();
    try {
      await expect(
        bootstrapSuperAdmin(handle.db, { email: 'a@example.com', password: '12345678901' }),
      ).rejects.toThrow(/at least 12/);
      expect(await handle.db.select().from(users)).toHaveLength(0);
    } finally {
      await handle.close();
    }
  });
});
