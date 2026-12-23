'use client';

import { Skeleton } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import type { ContactDetail } from '../../../lib/crm';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { useT } from '../../i18n';
import { MessagesSkeleton } from '../../skeletons';
import { EmptyState } from '../../ui';

/** Goes on to the contact's latest conversation, or to the contact when there is none (criterion 6). */
export function OpenConversation({ me, id }: { me: Me; id: string }) {
  const tr = useT();
  const [problem, setProblem] = useState<'missing' | 'failed' | null>(null);

  const open = useCallback(async () => {
    setProblem(null);
    try {
      const contact = await api<ContactDetail>(`/contacts/${encodeURIComponent(id)}`);
      const latest = contact.conversations[0];
      window.location.replace(latest ? `/?c=${latest.id}` : `/contacts/${contact.id}`);
    } catch (err) {
      const to = err instanceof ApiError && err.status === 404 ? err.body.movedTo : undefined;
      if (typeof to === 'string') window.location.replace(`/c/${to}`);
      else setProblem(err instanceof ApiError && err.status < 500 ? 'missing' : 'failed');
    }
  }, [id]);

  useEffect(() => {
    void open();
  }, [open]);

  return (
    <div className="app">
      <TopBar me={me} current="inbox" />
      <main className="page">
        {problem === null && (
          <Skeleton label={tr('inbox.openingConversation')}>
            <div className="timeline">
              <MessagesSkeleton />
            </div>
          </Skeleton>
        )}
        {problem === 'missing' && (
          <EmptyState icon="contacts" title={tr('contacts.contactNotFound')} />
        )}
        {problem === 'failed' && (
          <p className="error" role="alert">
            {tr('contacts.couldntLoadTheContact')}{' '}
            <button type="button" onClick={() => void open()}>
              {tr('common.tryAgain')}
            </button>
          </p>
        )}
      </main>
    </div>
  );
}
