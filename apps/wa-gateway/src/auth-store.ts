import {
  type AuthCipher,
  authKeyAad,
  type Db,
  forgetContactNames,
  schema,
  withTenant,
} from '@superbaileys/db';
import {
  type AuthenticationCreds,
  type AuthenticationState,
  BufferJSON,
  initAuthCreds,
  proto,
  type SignalDataSet,
  type SignalDataTypeMap,
} from 'baileys';
import { and, eq, inArray, ne } from 'drizzle-orm';

const { waAuthKeys } = schema;

export interface NumberRef {
  id: string;
  agencyId: string;
  companyId: string;
}

export interface PostgresAuthState {
  state: AuthenticationState;
  /** Persists the creds as they are now (snapshot taken at call time, written in order). */
  saveCreds: () => Promise<void>;
  /** Deletes every credential row of the number (logout, 401, 411 only - AD-009). */
  wipe: () => Promise<void>;
  /** Resolves once every write issued so far has landed. */
  flush: () => Promise<void>;
}

const CREDS = 'creds';

/** Whether these creds belong to a linked device: set by WhatsApp's pair-success, not by a pairing request. */
export const isPaired = (creds: Pick<AuthenticationCreds, 'account'> | undefined): boolean =>
  !!creds?.account;

function encode(
  cipher: AuthCipher,
  number: NumberRef,
  type: string,
  keyId: string,
  value: unknown,
) {
  const json = JSON.stringify(value, BufferJSON.replacer);
  return cipher.encrypt(Buffer.from(json, 'utf8'), authKeyAad(number.id, type, keyId));
}

function decode<T>(
  cipher: AuthCipher,
  number: NumberRef,
  type: string,
  keyId: string,
  value: Buffer,
): T {
  const json = cipher.decrypt(value, authKeyAad(number.id, type, keyId)).toString('utf8');
  let parsed = JSON.parse(json, BufferJSON.reviver);
  if (type === 'app-state-sync-key' && parsed) {
    parsed = proto.Message.AppStateSyncKeyData.fromObject(parsed);
  }
  return parsed as T;
}

/** Reads one number's creds, or null when none are stored. Throws AuthKeyUnreadableError. */
export async function readCreds(
  db: Db,
  cipher: AuthCipher,
  number: NumberRef,
): Promise<AuthenticationCreds | null> {
  const rows = await withTenant(db, tenantOf(number), (tx) =>
    tx
      .select({ value: waAuthKeys.value })
      .from(waAuthKeys)
      .where(
        and(
          eq(waAuthKeys.numberId, number.id),
          eq(waAuthKeys.type, CREDS),
          eq(waAuthKeys.keyId, CREDS),
        ),
      ),
  );
  const row = rows[0];
  return row ? decode<AuthenticationCreds>(cipher, number, CREDS, CREDS, row.value) : null;
}

const tenantOf = (n: NumberRef) => ({ agencyId: n.agencyId, companyIds: [n.companyId] });

/**
 * Baileys auth state kept in `wa_auth_keys` (AD-010): every value encrypted, every write of the
 * number applied in the order Baileys made it, through one chain.
 */
export async function usePostgresAuthState(
  db: Db,
  cipher: AuthCipher,
  number: NumberRef,
): Promise<PostgresAuthState> {
  const creds = (await readCreds(db, cipher, number)) ?? initAuthCreds();

  let chain: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const run = chain.then(work);
    chain = run.catch(() => undefined);
    return run;
  };
  const tx = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, tenantOf(number), fn);

  const keys: AuthenticationState['keys'] = {
    async get<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
      const result: { [id: string]: SignalDataTypeMap[T] } = {};
      if (ids.length === 0) return result;
      // Reads wait for earlier writes so Baileys never reads a value older than one it wrote.
      await chain;
      const rows = await tx((t) =>
        t
          .select({ keyId: waAuthKeys.keyId, value: waAuthKeys.value })
          .from(waAuthKeys)
          .where(
            and(
              eq(waAuthKeys.numberId, number.id),
              eq(waAuthKeys.type, type),
              inArray(waAuthKeys.keyId, ids),
            ),
          ),
      );
      for (const row of rows) {
        const value = decode<SignalDataTypeMap[T]>(cipher, number, type, row.keyId, row.value);
        if (value !== null && value !== undefined) result[row.keyId] = value;
      }
      return result;
    },
    set(data: SignalDataSet) {
      const writes: { type: string; keyId: string; value: Buffer }[] = [];
      const deletes: { type: string; keyId: string }[] = [];
      for (const type of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
        for (const [keyId, value] of Object.entries(data[type] ?? {})) {
          if (value === null || value === undefined) deletes.push({ type, keyId });
          else writes.push({ type, keyId, value: encode(cipher, number, type, keyId, value) });
        }
      }
      return enqueue(() =>
        tx(async (t) => {
          for (const w of writes) {
            await t
              .insert(waAuthKeys)
              .values({
                numberId: number.id,
                agencyId: number.agencyId,
                companyId: number.companyId,
                type: w.type,
                keyId: w.keyId,
                value: w.value,
              })
              .onConflictDoUpdate({
                target: [waAuthKeys.numberId, waAuthKeys.type, waAuthKeys.keyId],
                set: { value: w.value, updatedAt: new Date() },
              });
          }
          for (const d of deletes) {
            await t
              .delete(waAuthKeys)
              .where(
                and(
                  eq(waAuthKeys.numberId, number.id),
                  eq(waAuthKeys.type, d.type),
                  eq(waAuthKeys.keyId, d.keyId),
                ),
              );
          }
        }),
      );
    },
    clear() {
      return enqueue(() =>
        tx((t) =>
          t
            .delete(waAuthKeys)
            .where(and(eq(waAuthKeys.numberId, number.id), ne(waAuthKeys.type, CREDS))),
        ),
      ).then(() => undefined);
    },
    async *listIds<T extends keyof SignalDataTypeMap>(type: T) {
      await chain;
      const rows = await tx((t) =>
        t
          .select({ keyId: waAuthKeys.keyId })
          .from(waAuthKeys)
          .where(and(eq(waAuthKeys.numberId, number.id), eq(waAuthKeys.type, type))),
      );
      for (const row of rows) yield row.keyId;
    },
    async *list<T extends keyof SignalDataTypeMap>(type: T) {
      await chain;
      const rows = await tx((t) =>
        t
          .select({ keyId: waAuthKeys.keyId, value: waAuthKeys.value })
          .from(waAuthKeys)
          .where(and(eq(waAuthKeys.numberId, number.id), eq(waAuthKeys.type, type))),
      );
      for (const row of rows) {
        yield [
          row.keyId,
          decode<SignalDataTypeMap[T]>(cipher, number, type, row.keyId, row.value),
        ] as const;
      }
    },
  };

  return {
    state: { creds, keys },
    saveCreds() {
      const value = encode(cipher, number, CREDS, CREDS, creds);
      return enqueue(() =>
        tx((t) =>
          t
            .insert(waAuthKeys)
            .values({
              numberId: number.id,
              agencyId: number.agencyId,
              companyId: number.companyId,
              type: CREDS,
              keyId: CREDS,
              value,
            })
            .onConflictDoUpdate({
              target: [waAuthKeys.numberId, waAuthKeys.type, waAuthKeys.keyId],
              set: { value, updatedAt: new Date() },
            }),
        ),
      ).then(() => undefined);
    },
    wipe() {
      return enqueue(() =>
        tx((t) => t.delete(waAuthKeys).where(eq(waAuthKeys.numberId, number.id))),
      ).then(() => undefined);
    },
    flush: () => chain.then(() => undefined),
  };
}

/** Deletes every credential row of a number without reading them (socketless logout). */
export async function wipeAuthKeys(db: Db, number: NumberRef): Promise<void> {
  await withTenant(db, tenantOf(number), async (t) => {
    await t.delete(waAuthKeys).where(eq(waAuthKeys.numberId, number.id));
    // the next link may be another phone, with another address book (68-contact-names criterion 10)
    await forgetContactNames(t, number.id);
  });
}
