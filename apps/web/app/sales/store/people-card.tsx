'use client';

import { useToast } from '@superbaileys/ui';
import { useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import type { StoreView } from '../../../lib/store';
import {
  choiceText,
  inPlace,
  NOBODY,
  type StorePeople,
  type StorePerson,
  salesMadeText,
} from '../../../lib/store-people';
import { useT } from '../../i18n';
import { RowsSkeleton } from '../../skeletons';
import { EmptyState } from '../../ui';

/** Who each person of the store is here (121-store-people criterion 7); a choice is saved at once. */
export function PeopleCard({
  store,
  people,
  failed,
  reload,
}: {
  store: StoreView;
  people: StorePeople | undefined;
  failed: boolean;
  reload: () => Promise<void>;
}) {
  const tr = useT();
  // of the whole list: the answer of a choice takes the place of the one before, and covers no row
  const say = useToast('success');
  const sayError = useToast('error');
  const order = useRef<string[]>([]);
  const [asked, setAsked] = useState(false);

  // the list of the store as it is now; without an answer, the one there was
  useEffect(() => {
    let here = true;
    void api(`/stores/${store.id}/people/read`, { method: 'POST', body: {} })
      .catch(() => null)
      .then(() => reload())
      .then(() => here && setAsked(true));
    return () => {
      here = false;
    };
  }, [store.id, reload]);

  if (!people) {
    if (!failed) return <RowsSkeleton n={3} state={false} />;
    return (
      <p className="error" role="alert">
        {tr('storePeople.couldntLoad')}{' '}
        <button type="button" onClick={() => void reload()}>
          {tr('common.tryAgain')}
        </button>
      </p>
    );
  }
  if (people.people.length === 0) {
    if (!asked) return <RowsSkeleton n={3} state={false} />;
    return (
      <EmptyState icon="team" title={tr('storePeople.empty')} text={tr('storePeople.emptyHint')} />
    );
  }
  const rows = inPlace(people.people, order.current);
  order.current = rows.map((p) => p.id);
  return (
    <>
      <p className="sale-muted">{tr('storePeople.intro')}</p>
      <ul className="store-people">
        {rows.map((p) => (
          <Person
            key={p.id}
            person={p}
            users={people.users}
            storeId={store.id}
            {...{ reload, say, sayError }}
          />
        ))}
      </ul>
    </>
  );
}

function Person({
  person: p,
  users,
  storeId,
  reload,
  say,
  sayError,
}: {
  person: StorePerson;
  users: StorePeople['users'];
  storeId: string;
  reload: () => Promise<void>;
  say: (text: string | null) => void;
  sayError: (text: string | null) => void;
}) {
  const tr = useT();
  /** On its way; a refusal goes back to what was there. */
  const [saving, setSaving] = useState<string | null>(null);
  /** What the api kept, until the list read again says it too. */
  const [kept, setKept] = useState<string | null>(null);
  const read = p.state === 'nobody' ? NOBODY : (p.user?.id ?? '');
  // biome-ignore lint/correctness/useExhaustiveDependencies: any new reading is newer than the choice
  useEffect(() => setKept(null), [read]);
  const now = kept ?? read;

  async function choose(value: string) {
    if (saving !== null) return;
    setSaving(value);
    say(null);
    sayError(null);
    const user = users.find((u) => u.id === value) ?? null;
    try {
      const { sales } = await api<{ sales: number }>(`/stores/${storeId}/people`, {
        method: 'PUT',
        body: { personId: p.id, userId: user?.id ?? null },
      });
      setKept(value);
      say(choiceText(tr, p.name, user?.name ?? null, sales));
    } catch (err) {
      const gone = err instanceof ApiError && err.code === 'invalid_owner';
      sayError(
        gone ? tr('storePeople.notMember') : tr('storePeople.couldntSave', { person: p.name }),
      );
    }
    await reload();
    setSaving(null);
  }

  return (
    <li>
      <div>
        <strong>{p.name}</strong>
        {p.email && <span className="muted">{p.email}</span>}
        <span className="muted">
          {salesMadeText(tr, p.sales)}
          {p.left && ` · ${tr('storePeople.left')}`}
        </span>
      </div>
      <select
        aria-label={tr('storePeople.whoIs', { name: p.name })}
        className={now === '' && saving === null ? 'store-person-waiting' : undefined}
        value={saving ?? now}
        aria-busy={saving !== null}
        onChange={(e) => void choose(e.target.value)}
      >
        {now === '' && (
          <option value="" disabled>
            {tr('storePeople.choose')}
          </option>
        )}
        {users.map((u) => (
          <option key={u.id} value={u.id}>
            {tr('storePeople.userWithEmail', { name: u.name, email: u.email })}
          </option>
        ))}
        <option value={NOBODY}>{tr('storePeople.nobody')}</option>
      </select>
    </li>
  );
}
