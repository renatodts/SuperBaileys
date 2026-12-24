'use client';

import { type KeyboardEvent, useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { type ContactPage, contactName, personLabel, phoneLabel } from '../../lib/crm';
import type { PickedContact } from '../../lib/new-deal';
import { useT } from '../i18n';
import { PairsSkeleton } from '../skeletons';

/** For a search or a quantity inside a form: Enter never submits it (84-new-deal-form criterion 9). */
export const ignoreEnter = (e: KeyboardEvent<HTMLInputElement>) => {
  if (e.key === 'Enter') e.preventDefault();
};

/** A contact of the workspace, by name or phone. */
export function ContactPicker({
  workspaceId,
  picked,
  onPick,
}: {
  workspaceId: string;
  picked: PickedContact | null;
  onPick: (c: PickedContact) => void;
}) {
  const tr = useT();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<PickedContact[] | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      const p = new URLSearchParams({ workspaceId });
      if (q.trim()) p.set('q', q.trim());
      void api<ContactPage>(`/contacts?${p}`)
        .then((r) => setFound(r.items.slice(0, 8)))
        .catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q, workspaceId]);

  return (
    <fieldset className="contact-picker">
      <legend>{tr('common.contact')}</legend>
      {picked && (
        <p>
          <strong>{personLabel(tr, picked)}</strong>{' '}
          <span className="muted">{phoneLabel(tr, picked.phone)}</span>
        </p>
      )}
      <input
        type="search"
        aria-label={tr('sales.searchContact')}
        placeholder={tr('sales.searchByNameOrPhone')}
        value={q}
        maxLength={100}
        onKeyDown={ignoreEnter}
        onChange={(e) => setQ(e.target.value)}
      />
      {!found && <PairsSkeleton list="picker-list" row="" n={8} />}
      {found && found.length === 0 && <p className="muted">{tr('sales.noContactsFound')}</p>}
      {found && found.length > 0 && (
        <ul className="picker-list">
          {found.map((c) => (
            <li key={c.id}>
              <button type="button" aria-pressed={picked?.id === c.id} onClick={() => onPick(c)}>
                {contactName(tr, c.name)} <span className="muted">{phoneLabel(tr, c.phone)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
