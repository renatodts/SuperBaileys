'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../../lib/client';
import {
  type ActivityItem,
  activityText,
  type ContactConversation,
  statusLabel,
} from '../../../lib/crm';
import { timeLabel } from '../../../lib/format';
import type { TimelineItem } from '../../../lib/types';
import { Bubble } from '../../inbox';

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
  const [open, setOpen] = useState<string | null>(conversations[0]?.id ?? null);
  if (conversations.length === 0) return <p className="empty">Nenhuma conversa ainda.</p>;
  return (
    <div className="history">
      <ul className="history-list">
        {conversations.map((cv) => (
          <li key={cv.id} aria-current={cv.id === open}>
            <button type="button" className="link history-pick" onClick={() => setOpen(cv.id)}>
              <strong>{cv.number.label}</strong> · {statusLabel(cv)}
            </button>
            <span className="muted"> · {timeLabel(cv.lastMessageAt)}</span>
            {cv.preview && <div className="muted preview">{cv.preview}</div>}
            <a href={`/?c=${cv.id}`}>Abrir na caixa de entrada</a>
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
  const [items, setItems] = useState<TimelineItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [failed, setFailed] = useState(false);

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
    setItems((prev) => [...page.items, ...(prev ?? [])]);
    setHasMore(page.hasMore);
  }

  return (
    <section className="timeline readonly" aria-label="Mensagens da conversa">
      {failed && (
        <p className="error" role="alert">
          Não foi possível carregar as mensagens.
        </p>
      )}
      {!items && !failed && <p className="muted">Carregando mensagens…</p>}
      {hasMore && (
        <button type="button" onClick={() => void older()} style={{ alignSelf: 'center' }}>
          Carregar anteriores
        </button>
      )}
      {items?.length === 0 && <p className="muted">Sem mensagens.</p>}
      {items?.map((m) => (
        <Bubble key={m.id} m={m} />
      ))}
    </section>
  );
}

/** Who changed the contact, newest first, 50 at a time (criterion 30). */
export function Activity({ contactId, version }: { contactId: string; version: number }) {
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

  if (!items) return <p className="muted">Carregando atividade…</p>;
  if (items.length === 0) return <p className="muted">Nenhuma alteração registrada.</p>;
  return (
    <>
      <ul className="activity">
        {items.map((a) => (
          <li key={a.id}>
            <span>{activityText(a)}</span>
            <time className="muted" dateTime={a.createdAt}>
              {new Date(a.createdAt).toLocaleString('pt-BR', {
                dateStyle: 'short',
                timeStyle: 'short',
              })}
            </time>
          </li>
        ))}
      </ul>
      {next && (
        <button type="button" onClick={() => void more()}>
          Carregar mais
        </button>
      )}
    </>
  );
}
