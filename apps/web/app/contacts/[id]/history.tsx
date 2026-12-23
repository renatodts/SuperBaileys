'use client';

import { ChatScroll, type ChatScrollHandle, Skeleton } from '@superbaileys/ui';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../../lib/client';
import {
  type ActivityItem,
  activityText,
  type ContactConversation,
  statusLabel,
} from '../../../lib/crm';
import { dateTimeText } from '../../../lib/dates';
import { newestOf, timeLabel } from '../../../lib/format';
import type { TimelineItem } from '../../../lib/types';
import { useT } from '../../i18n';
import { Bubble, DayLine } from '../../inbox';
import { ActivitySkeleton, MessagesSkeleton } from '../../skeletons';

/**
 * The contact's conversations, one per number, and the chosen one's messages read-only
 * (08-crm criteria 28, 29, 31). Refreshes when `version` changes (a realtime event).
 */
export function ConversationHistory({
  conversations,
  version,
}: {
  conversations: ContactConversation[];
  version: number;
}) {
  const tr = useT();
  const [open, setOpen] = useState<string | null>(conversations[0]?.id ?? null);
  if (conversations.length === 0)
    return <p className="empty">{tr('contacts.noConversationsYet')}</p>;
  return (
    <div className="history">
      <ul className="history-list">
        {conversations.map((cv) => (
          <li key={cv.id} aria-current={cv.id === open}>
            <div className="history-head">
              <button type="button" className="link history-pick" onClick={() => setOpen(cv.id)}>
                {tr('contacts.whatsappNumber', { number: cv.number.label })}
              </button>
              <span className="muted nowrap">{timeLabel(tr, cv.lastMessageAt)}</span>
            </div>
            <div className="muted">{statusLabel(tr, cv)}</div>
            {cv.preview && <div className="history-preview">{cv.preview}</div>}
            <a className="button" href={`/?c=${cv.id}`}>
              {tr('contacts.openInTheInbox')}
            </a>
          </li>
        ))}
      </ul>
      {open && <ReadOnlyTimeline key={open} conversationId={open} version={version} />}
    </div>
  );
}

function ReadOnlyTimeline({
  conversationId,
  version,
}: {
  conversationId: string;
  version: number;
}) {
  const tr = useT();
  const [items, setItems] = useState<TimelineItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const chat = useRef<ChatScrollHandle>(null);

  const load = useCallback(async () => {
    try {
      const page = await api<{ items: TimelineItem[]; hasMore: boolean }>(
        `/conversations/${conversationId}/messages`,
      );
      // keep older pages already loaded
      setItems((prev) => {
        if (!prev) return page.items;
        const fresh = new Set(page.items.map((m) => m.id));
        return [...prev.filter((m) => !fresh.has(m.id)), ...page.items];
      });
      setHasMore((h) => h || page.hasMore);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [conversationId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is the refresh signal
  useEffect(() => {
    void load();
  }, [load, version]);

  async function older() {
    const first = items?.[0];
    if (!first) return;
    const page = await api<{ items: TimelineItem[]; hasMore: boolean }>(
      `/conversations/${conversationId}/messages?before=${first.id}`,
    );
    chat.current?.hold(() => {
      setItems((prev) => [...page.items, ...(prev ?? [])]);
      setHasMore(page.hasMore);
    });
  }

  return (
    <ChatScroll
      role="region"
      chat={chat}
      newest={newestOf(items ?? [])}
      className="timeline readonly"
      aria-label={tr('contacts.conversationMessages')}
    >
      {failed && (
        <p className="error" role="alert">
          {tr('contacts.couldntLoadTheMessages')}
        </p>
      )}
      {!items && !failed && (
        <Skeleton>
          <MessagesSkeleton />
        </Skeleton>
      )}
      {hasMore && (
        <button type="button" onClick={() => void older()} style={{ alignSelf: 'center' }}>
          {tr('contacts.loadEarlier')}
        </button>
      )}
      {items?.length === 0 && <p className="muted">{tr('contacts.noMessages')}</p>}
      {items?.map((m, i) => (
        <Fragment key={m.id}>
          <DayLine at={m.createdAt} before={items[i - 1]?.createdAt} />
          <Bubble m={m} />
        </Fragment>
      ))}
    </ChatScroll>
  );
}

/** Who changed the contact, newest first, 50 at a time (criterion 30). */
export function Activity({ contactId, version }: { contactId: string; version: number }) {
  const tr = useT();
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const page = await api<{ items: ActivityItem[]; nextCursor: string | null }>(
        `/contacts/${contactId}/activity`,
      );
      setItems(page.items);
      setNext(page.nextCursor);
    } catch {
      setItems([]);
    }
  }, [contactId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is the refresh signal
  useEffect(() => {
    void load();
  }, [load, version]);

  async function more() {
    if (!next) return;
    const page = await api<{ items: ActivityItem[]; nextCursor: string | null }>(
      `/contacts/${contactId}/activity?before=${next}`,
    );
    setItems((prev) => [...(prev ?? []), ...page.items]);
    setNext(page.nextCursor);
  }

  if (!items) return <ActivitySkeleton />;
  if (items.length === 0) return <p className="muted">{tr('contacts.noChangesRecorded')}</p>;
  return (
    <>
      <ul className="activity">
        {items.map((a) => (
          <li key={a.id}>
            <span>{activityText(tr, a)}</span>
            <time className="muted" dateTime={a.createdAt}>
              {dateTimeText(tr, a.createdAt)}
            </time>
          </li>
        ))}
      </ul>
      {next && (
        <button type="button" onClick={() => void more()}>
          {tr('common.loadMore')}
        </button>
      )}
    </>
  );
}
