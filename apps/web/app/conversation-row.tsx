'use client';

import type { ReactNode } from 'react';
import { conversationLabel, statusLabels, timeLabel } from '../lib/format';
import { severalWorkspaces } from '../lib/mode';
import { previewLine } from '../lib/server-text';
import type { ConversationItem, Me } from '../lib/types';
import { ContactAvatar } from './contacts/avatar';
import { photoSrc } from './contacts/photo';
import { useT } from './i18n';

/** One conversation of the list, and of the results of the search (125-inbox-search). */
export function ConversationRow({
  c,
  me,
  open,
  onOpen,
  said,
}: {
  c: ConversationItem;
  me: Me;
  open: boolean;
  onOpen: () => void;
  /** A message found in it takes the place of its last one. */
  said?: { at: string; text: ReactNode };
}) {
  const tr = useT();
  return (
    <button type="button" className="thread-row" aria-current={open} onClick={onOpen}>
      <ContactAvatar name={conversationLabel(tr, c)} photo={photoSrc(c.contact)} />
      <span className="row1">
        <span className="name">
          {conversationLabel(tr, c)}
          {c.group && <span className="group-badge">{tr('common.group')}</span>}
        </span>
        <span className="time">{timeLabel(tr, said?.at ?? c.lastMessageAt)}</span>
      </span>
      {said ? (
        <span className="preview found">{said.text}</span>
      ) : (
        <span className="preview">{previewLine(tr, c.preview ?? '')}</span>
      )}
      <span className="meta">
        {severalWorkspaces(me) && <span className="tag">{c.workspace.name}</span>}
        <span className="number-name">{c.number.label}</span>
        {c.department && <span>· {c.department.name}</span>}
        <span>· {c.owner.name ?? statusLabels(tr)[c.status]}</span>
        {!said && c.unreadCount > 0 && (
          <span
            className="unread"
            title={tr('inbox.unreadcountUnread', { unreadCount: c.unreadCount })}
          >
            {c.unreadCount}
          </span>
        )}
      </span>
    </button>
  );
}
