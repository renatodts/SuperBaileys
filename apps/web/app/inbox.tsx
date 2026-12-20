'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../lib/client';
import {
  contactLabel,
  DELIVERY_LABEL,
  errorText,
  eventText,
  kindLabel,
  STATUS_LABEL,
  timeLabel,
  VIEWS,
} from '../lib/format';
import type { CanAct, ConversationItem, InboxView, Me, TimelineItem } from '../lib/types';
import { NumbersBanner, type RealtimeEvent, TopBar, useNumbers, useRealtime } from './chrome';

type Detail = ConversationItem & { canAct: CanAct };

export function Inbox({ me }: { me: Me }) {
  const [view, setView] = useState<InboxView>('all');
  const [companyId, setCompanyId] = useState('');
  const [items, setItems] = useState<ConversationItem[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [listError, setListError] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const { numbers, reload: reloadNumbers } = useNumbers();
  const chatRef = useRef<{ refresh: () => void } | null>(null);

  const query = useCallback(
    (cursor?: string) => {
      const p = new URLSearchParams({ view });
      if (companyId) p.set('companyId', companyId);
      if (cursor) p.set('cursor', cursor);
      return `/conversations?${p}`;
    },
    [view, companyId],
  );

  const loadList = useCallback(async () => {
    try {
      const page = await api<{ items: ConversationItem[]; nextCursor: string | null }>(query());
      setItems(page.items);
      setNextCursor(page.nextCursor);
      setListError(false);
    } catch {
      setListError(true);
    }
  }, [query]);

  useEffect(() => {
    setItems(null);
    void loadList();
  }, [loadList]);

  async function loadMore() {
    if (!nextCursor) return;
    const page = await api<{ items: ConversationItem[]; nextCursor: string | null }>(
      query(nextCursor),
    );
    setItems((prev) => [
      ...(prev ?? []),
      ...page.items.filter((i) => !prev?.some((p) => p.id === i.id)),
    ]);
    setNextCursor(page.nextCursor);
  }

  // Live: refetch the first page (debounced) and the open conversation when it changed.
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onEvent = useCallback(
    (e: RealtimeEvent) => {
      if (e.kind === 'number') {
        void reloadNumbers();
        return;
      }
      if (pending.current) clearTimeout(pending.current);
      pending.current = setTimeout(() => void loadList(), 150);
      if (e.conversationId && e.conversationId === selected) chatRef.current?.refresh();
    },
    [loadList, reloadNumbers, selected],
  );
  useRealtime(onEvent, () => {
    void loadList();
    chatRef.current?.refresh();
  });

  const noAccess = me.companies.length === 0 && !me.isMaster;

  return (
    <div className="app">
      <TopBar me={me} current="inbox" />
      <NumbersBanner numbers={numbers} />
      <div className={`inbox${selected ? ' has-chat' : ''}`}>
        <section className="list" aria-label="Conversas">
          <div className="filters">
            <nav className="tabs" aria-label="Visão">
              {VIEWS.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  aria-pressed={view === v.id}
                  onClick={() => setView(v.id)}
                >
                  {v.label}
                </button>
              ))}
            </nav>
            {me.companies.length > 1 && (
              <select
                aria-label="Empresa"
                value={companyId}
                onChange={(e) => setCompanyId(e.target.value)}
              >
                <option value="">Todas as empresas</option>
                {me.companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          {noAccess ? (
            <p className="empty">Sem acesso a nenhuma empresa.</p>
          ) : listError ? (
            <div className="empty">
              <p>Não foi possível carregar as conversas.</p>
              <button type="button" onClick={() => void loadList()}>
                Tentar de novo
              </button>
            </div>
          ) : items === null ? (
            <p className="empty" aria-busy="true">
              Carregando conversas…
            </p>
          ) : items.length === 0 ? (
            <p className="empty">Nenhuma conversa por aqui.</p>
          ) : (
            <ul>
              {items.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    aria-current={c.id === selected}
                    onClick={() => setSelected(c.id)}
                  >
                    <span className="row1">
                      <span className="name">{contactLabel(c.contact)}</span>
                      <span className="time">{timeLabel(c.lastMessageAt)}</span>
                    </span>
                    <span className="preview">{c.preview ?? ''}</span>
                    <span className="meta">
                      <span className="tag">{c.company.name}</span>
                      <span>{c.number.label}</span>
                      <span>· {c.owner.name ?? STATUS_LABEL[c.status]}</span>
                      {c.unreadCount > 0 && (
                        <span className="unread" title={`${c.unreadCount} não lidas`}>
                          {c.unreadCount}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
              {nextCursor && (
                <li className="empty">
                  <button type="button" onClick={() => void loadMore()}>
                    Carregar mais
                  </button>
                </li>
              )}
            </ul>
          )}
        </section>
        {selected ? (
          <Chat
            key={selected}
            id={selected}
            me={me}
            handle={chatRef}
            onBack={() => setSelected(null)}
            onChanged={() => void loadList()}
          />
        ) : (
          <section className="chat placeholder">
            <p>Escolha uma conversa.</p>
          </section>
        )}
      </div>
    </div>
  );
}

function Chat({
  id,
  me,
  handle,
  onBack,
  onChanged,
}: {
  id: string;
  me: Me;
  handle: React.RefObject<{ refresh: () => void } | null>;
  onBack: () => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [messages, setMessages] = useState<TimelineItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [noteMode, setNoteMode] = useState(false);
  const [replyTo, setReplyTo] = useState<TimelineItem | null>(null);
  const [transferring, setTransferring] = useState<{ id: string; name: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [d, page] = await Promise.all([
        api<Detail>(`/conversations/${id}`),
        api<{ items: TimelineItem[]; hasMore: boolean }>(`/conversations/${id}/messages`),
      ]);
      setDetail(d);
      setMessages((prev) => {
        // keep older pages already loaded
        const older = (prev ?? []).filter(
          (m) =>
            !page.items.some((p) => p.id === m.id) &&
            m.createdAt < (page.items[0]?.createdAt ?? ''),
        );
        return [...older, ...page.items];
      });
      setHasMore((h) => h || page.hasMore);
      if (d.unreadCount > 0) await api(`/conversations/${id}/read`, { method: 'POST' });
    } catch (err) {
      setError(err instanceof ApiError ? errorText(err.code) : errorText(undefined));
    }
  }, [id]);

  useEffect(() => {
    handle.current = { refresh: () => void refresh() };
    return () => {
      handle.current = null;
    };
  }, [handle, refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const lastId = messages?.[messages.length - 1]?.id;
  useEffect(() => {
    if (lastId) bottom.current?.scrollIntoView({ block: 'end' });
  }, [lastId]);

  async function loadOlder() {
    const first = messages?.[0];
    if (!first) return;
    const page = await api<{ items: TimelineItem[]; hasMore: boolean }>(
      `/conversations/${id}/messages?before=${first.id}`,
    );
    setMessages((prev) => [...page.items, ...(prev ?? [])]);
    setHasMore(page.hasMore);
  }

  async function act(path: string, body?: unknown) {
    setBusy(true);
    setError(null);
    try {
      setDetail(
        await api<Detail>(`/conversations/${id}/${path}`, { method: 'POST', body: body ?? {} }),
      );
      onChanged();
      await refresh();
    } catch (err) {
      if (err instanceof ApiError)
        setError(errorText(err.code, err.body.ownerName as string | undefined));
      else setError(errorText(undefined));
    } finally {
      setBusy(false);
    }
  }

  async function openTransfer() {
    setTransferring(await api<{ id: string; name: string }[]>(`/conversations/${id}/assignees`));
  }

  const clientId = useRef<string | null>(null);
  async function send() {
    if (!text.trim()) return;
    clientId.current ??= crypto.randomUUID();
    setBusy(true);
    setError(null);
    try {
      await api(`/conversations/${id}/messages`, {
        method: 'POST',
        body: {
          text,
          clientMessageId: clientId.current,
          ...(noteMode ? { note: true } : {}),
          ...(replyTo && !noteMode ? { quotedMessageId: replyTo.id } : {}),
        },
      });
      setText('');
      setReplyTo(null);
      clientId.current = null;
      onChanged();
      await refresh();
    } catch (err) {
      // the text stays; a retry reuses the same clientMessageId (criterion 19)
      if (err instanceof ApiError) {
        setError(errorText(err.code, err.body.ownerName as string | undefined));
        if (err.status < 500) clientId.current = null;
      } else setError(errorText(undefined));
    } finally {
      setBusy(false);
    }
  }

  const can = detail?.canAct;
  const actions = (() => {
    if (!detail || !can) return [];
    const list: { label: string; run: () => void; primary?: boolean }[] = [];
    if (can.take) {
      list.push({
        label: detail.status === 'resolved' ? 'Reabrir' : 'Assumir',
        run: () => void act('take'),
        primary: true,
      });
    }
    if (can.transfer) list.push({ label: 'Transferir', run: () => void openTransfer() });
    if (can.release) list.push({ label: 'Devolver', run: () => void act('release') });
    if (can.resolve) list.push({ label: 'Resolver', run: () => void act('resolve') });
    return list;
  })();

  if (!detail || !messages) {
    return (
      <section className="chat placeholder" aria-busy="true">
        <p>{error ?? 'Carregando…'}</p>
      </section>
    );
  }

  const ownerLine =
    detail.status === 'open'
      ? `Em atendimento por ${detail.owner.id === me.user.id ? 'você' : (detail.owner.name ?? 'alguém')}`
      : STATUS_LABEL[detail.status];

  return (
    <section className="chat" aria-label="Conversa">
      <header>
        <button type="button" className="back" onClick={onBack}>
          ← Conversas
        </button>
        <div>
          <h2>{contactLabel(detail.contact)}</h2>
          <div className="sub">
            {detail.contact.phone ? `+${detail.contact.phone} · ` : ''}
            {detail.company.name} · {detail.number.label} · {ownerLine}
          </div>
        </div>
        <div className="actions">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              className={a.primary ? 'primary' : undefined}
              disabled={busy}
              onClick={a.run}
            >
              {a.label}
            </button>
          ))}
        </div>
      </header>
      <div className="timeline">
        {hasMore && (
          <button type="button" onClick={() => void loadOlder()} style={{ alignSelf: 'center' }}>
            Mensagens anteriores
          </button>
        )}
        {messages.map((m) => (
          <Bubble
            key={m.id}
            m={m}
            onReply={!noteMode && can?.reply ? () => setReplyTo(m) : undefined}
          />
        ))}
        <div ref={bottom} />
      </div>
      <div className={`composer${noteMode ? ' note-mode' : ''}`}>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {replyTo && !noteMode && (
          <div className="replying">
            <span>Respondendo: {replyTo.text ?? kindLabel(replyTo) ?? ''}</span>
            <button type="button" className="link" onClick={() => setReplyTo(null)}>
              cancelar
            </button>
          </div>
        )}
        <textarea
          aria-label={noteMode ? 'Nota interna' : 'Mensagem'}
          placeholder={
            noteMode
              ? 'Nota interna: só a equipe vê'
              : can?.reply
                ? 'Escreva uma mensagem (Enter envia, Shift+Enter quebra linha)'
                : 'Outra pessoa está atendendo. Você pode deixar uma nota interna.'
          }
          value={text}
          maxLength={4096}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          disabled={busy || (!noteMode && !can?.reply)}
        />
        <div className="bar">
          <label>
            <input
              type="checkbox"
              checked={noteMode}
              onChange={(e) => setNoteMode(e.target.checked)}
            />{' '}
            Nota interna
          </label>
          <span className="spacer" />
          <button
            type="button"
            className="primary"
            disabled={busy || !text.trim() || (!noteMode && !can?.reply)}
            onClick={() => void send()}
          >
            {noteMode ? 'Salvar nota' : 'Enviar'}
          </button>
        </div>
      </div>
      {transferring && (
        <div className="modal-backdrop">
          <div className="modal" role="dialog" aria-label="Transferir conversa">
            <strong>Transferir para</strong>
            {transferring
              .filter((u) => u.id !== detail.owner.id)
              .map((u) => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => {
                    setTransferring(null);
                    void act('transfer', { userId: u.id });
                  }}
                >
                  {u.name}
                </button>
              ))}
            <button type="button" onClick={() => setTransferring(null)}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function Bubble({ m, onReply }: { m: TimelineItem; onReply?: (() => void) | undefined }) {
  if (m.kind === 'event') return <div className="event">{eventText(m.event)}</div>;
  const cls = m.kind === 'note' ? 'bubble note' : m.direction === 'out' ? 'bubble out' : 'bubble';
  const label = kindLabel(m);
  return (
    <div className={cls}>
      {m.kind === 'note' && <div className="label">Nota interna · {m.author.name}</div>}
      {m.direction === 'out' && m.author.type === 'phone' && (
        <div className="label">Enviada pelo celular</div>
      )}
      {m.direction === 'out' && m.author.type === 'user' && m.author.name && (
        <div className="label">{m.author.name}</div>
      )}
      {m.quoted && <div className="quote">{m.quoted.text ?? 'Mensagem apagada'}</div>}
      {m.deletedAt ? (
        <span className="deleted">Mensagem apagada</span>
      ) : (
        <>
          {label && <div className="label">{label}</div>}
          {m.kind === 'location' && m.location && (
            <a
              href={`https://www.google.com/maps?q=${m.location.latitude},${m.location.longitude}`}
              target="_blank"
              rel="noreferrer"
            >
              {m.location.latitude.toFixed(5)}, {m.location.longitude.toFixed(5)}
            </a>
          )}
          {m.text && m.kind !== 'contact' && <div>{m.text}</div>}
          {m.caption && <div>{m.caption}</div>}
        </>
      )}
      {m.reactions.length > 0 && (
        <div className="reactions">
          {m.reactions.map((r) => `${r.emoji}${r.count > 1 ? ` ${r.count}` : ''}`).join('  ')}
        </div>
      )}
      <div className="foot">
        {m.editedAt && !m.deletedAt && <span>editada</span>}
        <span>{timeLabel(m.createdAt)}</span>
        {m.status && m.direction === 'out' && (
          <span className={m.status === 'failed' ? 'failed' : undefined}>
            {DELIVERY_LABEL[m.status]}
            {m.status === 'failed' && m.failureReason ? ` (${m.failureReason})` : ''}
          </span>
        )}
        {onReply && m.kind !== 'note' && !m.deletedAt && (
          <button type="button" className="link" onClick={onReply}>
            responder
          </button>
        )}
      </div>
    </div>
  );
}
