'use client';

import { Bone, Bones, boneWidth, Skeleton } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/client';
import { participantsLabel } from '../lib/groups';
import type { GroupPanel as GroupPanelData } from '../lib/types';
import { useRealtime } from './chrome';
import { GroupBotSection } from './group-bot';
import { useT } from './i18n';
import { FieldBones } from './skeletons';
import { Icon } from './visual';

const ADMIN_LABEL: Record<GroupPanelData['participants'][number]['admin'], string | null> = {
  superadmin: 'admin',
  admin: 'admin',
  member: null,
};

/**
 * The group beside a conversation (24-wa-groups criterion 19): name, description and
 * participants, admins first; a participant who is a CRM contact links to the contact.
 */
export function GroupPanel({
  conversationId,
  onClose,
}: {
  conversationId: string;
  onClose: () => void;
}) {
  const tr = useT();
  const [group, setGroup] = useState<GroupPanelData | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setGroup(await api<GroupPanelData>(`/conversations/${conversationId}/group`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [conversationId]);

  useEffect(() => {
    setGroup(null);
    void load();
  }, [load]);

  // A group update publishes `conversation` for its conversation (criterion 23).
  useRealtime(
    (e) => {
      if (e.conversationId === conversationId && e.kind === 'conversation') void load();
    },
    () => void load(),
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <aside className="contact-panel" aria-label={tr('common.group')}>
      <header>
        <h2>{tr('common.group')}</h2>
        <button type="button" className="icon-button" onClick={onClose}>
          <Icon name="close" size={18} />
          <span className="sr">{tr('common.close')}</span>
        </button>
      </header>
      {failed && (
        <p className="error" role="alert">
          {tr('groups.couldntLoadTheGroup')}{' '}
          <button type="button" onClick={() => void load()}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {!group && !failed && (
        <Skeleton>
          <div className="panel-bones">
            <div className="panel-who">
              <strong>
                <Bone w={150} />
              </strong>
              <Bone w={100} />
            </div>
            <FieldBones n={2} />
            <ul className="participants">
              <Bones n={6}>
                {(i) => (
                  <li>
                    <Bone w={boneWidth(i)} />
                  </li>
                )}
              </Bones>
            </ul>
          </div>
        </Skeleton>
      )}
      {group && (
        <>
          <div className="panel-who">
            <strong>{group.subject || tr('common.group')}</strong>
            <span className="muted">{participantsLabel(tr, group.size)}</span>
          </div>
          {group.description && <p className="group-description">{group.description}</p>}
          <GroupBotSection
            conversationId={conversationId}
            group={group}
            onSaved={() => void load()}
          />
          <section aria-label={tr('groups.groupParticipants')}>
            <h3>{tr('groups.participants')}</h3>
            {group.participants.length === 0 ? (
              <p className="muted">{tr('groups.noKnownParticipantsYet')}</p>
            ) : (
              <ul className="participants">
                {group.participants.map((p) => (
                  <li key={p.jid}>
                    <span className="who">
                      {p.contactId ? <a href={`/contacts/${p.contactId}`}>{p.name}</a> : p.name}
                      {p.phone && p.phone !== p.name && <span className="muted"> {p.phone}</span>}
                    </span>
                    {ADMIN_LABEL[p.admin] && <span className="tag">{ADMIN_LABEL[p.admin]}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </aside>
  );
}
