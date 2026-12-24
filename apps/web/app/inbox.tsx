'use client';

import {
  ChatScroll,
  type ChatScrollHandle,
  END_SLACK_PX,
  Menu,
  type MenuItem,
  Switch,
} from '@superbaileys/ui';
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import {
  acceptFiles,
  attachBlock,
  batchText,
  droppedFiles,
  hasFiles,
  pasteAttaches,
} from '../lib/attachments';
import { resolveChoice } from '../lib/bots';
import { lacksWorkspace } from '../lib/brand';
import { type PanelTab, readPanel, salesButtonLabel, writePanel } from '../lib/chat-panel';
import { ApiError, api, uploadFile } from '../lib/client';
import {
  ContentId,
  composerAction,
  composerDisabled,
  composerLabels,
  keepIdAfter,
  type RecorderState,
  restoreText,
  SendIds,
  takeText,
} from '../lib/composer';
import { phoneLabel } from '../lib/crm';
import { timeText } from '../lib/dates';
import { dayLabel, startsDay } from '../lib/days';
import type { DealDrafts } from '../lib/deal-drafts';
import {
  type Department,
  type DepartmentFilter,
  departmentBotText,
  departmentLabel,
  departmentsOf,
  fullText,
  keepFilter,
  receivesByTurns,
} from '../lib/departments';
import {
  BOT_STOPPED_REASONS,
  botSayLabel,
  botStoppedText,
  conversationLabel,
  deliveryLabels,
  errorText,
  eventText,
  fileSize,
  kindLabel,
  mediaFetchText,
  mediaStateText,
  newestOf,
  REEVALUATED,
  statusLabels,
  views,
} from '../lib/format';
import {
  encodeMentions,
  groupBlock,
  insertMention,
  type MentionOption,
  mentionOptions,
  mentionQuery,
  mentionSegments,
  type PickedMention,
  participantsLabel,
  picksIn,
} from '../lib/groups';
import type { Translate } from '../lib/i18n';
import { neighbourTarget, type Target, targetsOf } from '../lib/inbox-search';
import { severalWorkspaces } from '../lib/mode';
import {
  type Draft,
  inFront,
  Outbox,
  type OutboxDeps,
  type OwnText,
  type Words,
} from '../lib/outbox';
import { typesToCustomer } from '../lib/own-typing';
import {
  fillReply,
  insertReply,
  type QuickReply,
  quickOptions,
  quickQuery,
  slashSend,
} from '../lib/quick-replies';
import { READ_RETRY_PAUSE_MS, shouldCallRead } from '../lib/read-receipts';
import {
  ariaKeys,
  canSwitchConversation,
  escapeAction,
  focusOnOpen,
  matchShortcut,
  mayRefocus,
  neighbourConversation,
  shortcutAllowed,
} from '../lib/shortcuts';
import { replacesText } from '../lib/special';
import { transcriptionErrorText, transcriptReasonText } from '../lib/transcription';
import type {
  BotOnResolve,
  CanAct,
  ConversationBot,
  ConversationItem,
  GroupPanel as GroupPanelData,
  HistoryView,
  InboxView,
  Me,
  TimelineItem,
} from '../lib/types';
import { typingText, viewersText } from '../lib/viewing';
import { browserVoiceDeps, VoiceSession } from '../lib/voice';
import { AttachmentList } from './attachment-list';
import { ChatPanel, useDocked } from './chat-panel/panel';
import { SalesTab, useClosedSales } from './chat-panel/sales';
import { useChatPresence } from './chat-presence';
import { NumbersBanner, type RealtimeEvent, TopBar, useNumbers, useRealtime } from './chrome';
import { ContactAvatar } from './contacts/avatar';
import { ContactTab } from './contacts/panel';
import { photoSrc, usePhotoCheck } from './contacts/photo';
import { useTags } from './contacts/tags';
import { ConversationRow } from './conversation-row';
import { GroupPanel } from './group-panel';
import { useT } from './i18n';
import { InboxFilters, type ListFilter } from './inbox-filters';
import { SearchField, SearchResults, useInboxSearch } from './inbox-search';
import { dialogOpen, placeOf, ShortcutsDialog, Tip } from './keys';
import { FirstStepsCard, InboxTour, useOnboarding, Welcome } from './onboarding';
import { useOwnTyping } from './own-typing';
import { usePhone } from './phone';
import { PollDialog } from './poll-dialog';
import { QuickReplyList, QuickReplyPicker, useQuickReplies } from './quick-replies';
import { newDealDrafts } from './sales/new-deal';
import { ChatSkeleton, ConversationsSkeleton } from './skeletons';
import { SpecialCard } from './special-card';
import { EmptyState, Modal, NoWorkspace, Sep } from './ui';
import { Avatar, Icon, QuietScene } from './visual';

/** What the inbox may ask the open conversation (refresh; whether Alt+↑/↓ may leave it). */
type ChatHandle = {
  refresh: () => void;
  canSwitch: () => boolean;
  presence: (e: RealtimeEvent) => void;
};

/** The primary button's tooltip in each of its actions (criterion 10). */
const primaryTip = (tr: Translate) =>
  ({
    record: { label: tr('inbox.recordAudio'), shortcut: 'record' },
    send: { label: tr('common.send'), shortcut: 'send' },
    'send-voice': { label: tr('inbox.sendAudio'), shortcut: 'send-voice' },
    note: { label: tr('inbox.saveNote'), shortcut: 'send' },
  }) as const;

/** The requests of a batch of files (59-inbox-media-v2 criteria 13-15). */
const outboxDeps = (tr: Translate): OutboxDeps<TimelineItem> => ({
  upload: (conversationId, file, send) =>
    uploadFile(`/conversations/${conversationId}/media`, file, {
      kind: send.as,
      clientMessageId: send.clientMessageId,
      ...(file.name ? { fileName: file.name.slice(0, 200) } : {}),
      ...(send.caption ? { caption: send.caption.text } : {}),
      ...(send.caption?.mentions.length ? { mentions: send.caption.mentions.join(',') } : {}),
      ...(send.caption?.mentionAll ? { mentionAll: '1' } : {}),
      ...(send.quote ? { quotedMessageId: send.quote.id } : {}),
    }),
  postText: (conversationId, words, quote) =>
    api(`/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: {
        text: words.text,
        clientMessageId: words.clientMessageId,
        ...(quote ? { quotedMessageId: quote.id } : {}),
        ...(words.mentions.length ? { mentions: words.mentions } : {}),
        ...(words.mentionAll ? { mentionAll: true } : {}),
      },
    }),
  explain: (err) =>
    err instanceof ApiError
      ? errorText(tr, err.code, err.body.ownerName as string | undefined)
      : errorText(tr, undefined),
});
/** A new one each time a row is chosen: the same message may be asked for again. */
interface OpenAt {
  messageId: string | null;
}
const FOUND_MS = 4000;
/** This close to the end of what is loaded, the newer messages are brought. */
const NEWER_PX = 300;
const NO_DRAFTS: Draft<TimelineItem>[] = [];

type Detail = ConversationItem & {
  canAct: CanAct;
  whatsappUnread?: number;
  bot?: ConversationBot;
  /** Older WhatsApp history of this chat (26-history-sync criterion 22). */
  history?: HistoryView | null;
};

export function Inbox({ me }: { me: Me }) {
  const tr = useT();
  const [view, setView] = useState<InboxView>('all');
  const [workspaceId, setWorkspaceId] = useState('');
  const [items, setItems] = useState<ConversationItem[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [listError, setListError] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  // where the open conversation was asked to open: at a message the search found, or at its end
  const [at, setAt] = useState<OpenAt>({ messageId: null });
  const openChat = useCallback((id: string | null, messageId: string | null = null) => {
    setSelected(id);
    setAt({ messageId });
  }, []);
  // `/?c=<id>` opens that conversation (08-crm criterion 29), e.g. from a contact's history.
  // The welcome waits for the address: it never covers a conversation someone came to open.
  const onboarding = useOnboarding(me);
  const startTour = onboarding.start;
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const c = query.get('c');
    if (c && /^[0-9a-f-]{36}$/i.test(c)) setSelected(c);
    else if (query.has('tour')) {
      // asked from the profile; a reload does not start it again
      window.history.replaceState(null, '', window.location.pathname);
      startTour();
    }
    setArrived(true);
  }, [startTour]);
  // The open conversation was joined into another one (60-contact-merge criterion 11): the unsent
  // text goes along.
  const draft = useRef<{ id: string; text: string; note: boolean } | null>(null);
  const moveTo = useCallback(
    (id: string, text: string, note: boolean) => {
      draft.current = { id, text, note };
      openChat(id);
    },
    [openChat],
  );
  // used once: coming back to the conversation later starts empty, as in any other
  useEffect(() => {
    if (draft.current && draft.current.id !== selected) draft.current = null;
  }, [selected]);
  const { numbers, reload: reloadNumbers } = useNumbers();
  const chatRef = useRef<ChatHandle | null>(null);
  // Files attached and being sent, per conversation: above the open one, so a batch goes on when
  // the person opens another (59-inbox-media-v2 criterion 21).
  const [outbox] = useState(() => new Outbox<TimelineItem>(outboxDeps(tr)));
  const drafts = useSyncExternalStore(outbox.subscribe, outbox.list, () => NO_DRAFTS);
  // new deals being filled in and saved, per conversation (88-chat-sales-panel criterion 9)
  const [dealDrafts] = useState(newDealDrafts);
  const stopped = drafts.filter((d) => d.unseen && d.id !== selected);
  useEffect(() => {
    const ask = (e: BeforeUnloadEvent) => {
      if (outbox.hasWork() || dealDrafts.hasWork()) e.preventDefault();
    };
    // a file dropped beside the conversation would make the browser leave the page (criterion 19)
    const over = (e: DragEvent) => {
      if (e.defaultPrevented || !hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    };
    const drop = (e: DragEvent) => {
      if (hasFiles(e.dataTransfer)) e.preventDefault();
    };
    window.addEventListener('beforeunload', ask);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('beforeunload', ask);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [outbox, dealDrafts]);
  const [help, setHelp] = useState(false);
  const helpReturn = useRef<Element | null>(null);
  const openHelp = useCallback(() => {
    helpReturn.current = document.activeElement;
    setHelp(true);
  }, []);
  const closeHelp = useCallback(() => {
    setHelp(false);
    const back = helpReturn.current;
    helpReturn.current = null;
    if (back instanceof HTMLElement && back.isConnected) requestAnimationFrame(() => back.focus());
  }, []);
  const [botPref, setBotPref] = useState<BotOnResolve>(me.preferences?.botOnResolve ?? 'ask');
  const botPrefSaves = useRef(0);
  const rememberBotPref = useCallback((v: BotOnResolve) => {
    botPrefSaves.current += 1;
    setBotPref(v);
  }, []);
  // It is chosen in My profile, maybe in another tab, and Back can show this page as it was then.
  useEffect(() => {
    const read = async () => {
      if (document.visibilityState !== 'visible') return;
      const asked = botPrefSaves.current;
      const now = await api<Me>('/me').catch(() => null);
      // an answer older than "Remember my choice" says what it was before
      if (now?.preferences?.botOnResolve && asked === botPrefSaves.current)
        setBotPref(now.preferences.botOnResolve);
    };
    void read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, []);

  // Departments (58-inbox-queues criteria 7, 18, 23): the filter, and who receives by round-robin.
  const [departments, setDepartments] = useState<Department[]>([]);
  const [departmentsLoaded, setDepartmentsLoaded] = useState(false);
  const [department, setDepartment] = useState<DepartmentFilter>('');
  const [receiving, setReceiving] = useState(me.preferences?.receiving ?? true);
  const [savingReceiving, setSavingReceiving] = useState(false);
  const [receivingError, setReceivingError] = useState(false);
  const loadDepartments = useCallback(async () => {
    const r = await api<Department[]>('/departments').catch(() => null);
    if (!r) return;
    setDepartments(r);
    setDepartmentsLoaded(true);
  }, []);
  useEffect(() => {
    void loadDepartments();
  }, [loadDepartments]);
  const offered = departmentsOf(departments, workspaceId);
  // a department deleted, or of another workspace: the filter goes back to every conversation
  useEffect(() => {
    if (departmentsLoaded) setDepartment((f) => keepFilter(f, departments, workspaceId));
  }, [departments, departmentsLoaded, workspaceId]);
  // Tag filter (61-crm-tools criterion 12): a tag deleted, or of another workspace, filters no more
  const [tagId, setTagId] = useState('');
  const { tags: tagsRead } = useTags(workspaceId || null);
  // the filter stays in its place while the tags of another workspace are read
  const [tags, setTags] = useState(tagsRead);
  useEffect(() => {
    if (tagsRead) setTags(tagsRead);
  }, [tagsRead]);
  useEffect(() => {
    if (tags) setTagId((t) => (tags.some((x) => x.id === t) ? t : ''));
  }, [tags]);
  // a group has no tag: its view does not offer the filter
  const tag = view === 'groups' ? '' : tagId;
  async function toggleReceiving(on: boolean) {
    setSavingReceiving(true);
    setReceivingError(false);
    try {
      await api('/me/preferences', { method: 'PATCH', body: { receiving: on } });
      setReceiving(on);
    } catch {
      setReceivingError(true);
    } finally {
      setSavingReceiving(false);
    }
  }

  // The search takes the place of the views, the filters and the list (125-inbox-search)
  const search = useInboxSearch(workspaceId, (kept) => {
    if (!kept || me.workspaces.some((w) => w.id === kept)) setWorkspaceId(kept);
  });
  // the tour shows what the search hides
  const searching = search.on && !onboarding.touring;
  const openTarget = selected ? { conversationId: selected, messageId: at.messageId } : null;
  const openFound = (t: Target) => openChat(t.conversationId, t.messageId);
  function openFirst() {
    const f = search.found;
    if (!searching || !f || !search.current) return;
    if (chatRef.current && !chatRef.current.canSwitch()) return;
    const contact = f.contacts.items[0];
    const to = targetsOf(f)[0];
    if (contact && !f.conversations.items.length) window.location.assign(`/contacts/${contact.id}`);
    else if (to) openFound(to);
  }

  const phone = usePhone();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filters: ListFilter[] = [];
  if (me.workspaces.length > 1) {
    filters.push({
      id: 'workspace',
      label: tr('common.workspace'),
      value: workspaceId,
      onChange: setWorkspaceId,
      options: [
        { value: '', label: tr('inbox.allWorkspaces') },
        ...me.workspaces.map((c) => ({ value: c.id, label: c.name })),
      ],
    });
  }
  if (offered.length > 0) {
    filters.push({
      id: 'department',
      label: tr('common.department'),
      value: department,
      onChange: setDepartment,
      options: [
        { value: '', label: tr('inbox.allDepartments') },
        { value: 'mine', label: tr('inbox.myDepartments') },
        { value: 'none', label: tr('inbox.noDepartment') },
        ...offered.map((q) => ({ value: q.id, label: departmentLabel(q, offered, me.workspaces) })),
      ],
    });
  }
  if (view !== 'groups' && tags && tags.length > 0) {
    filters.push({
      id: 'tag',
      label: tr('common.tag'),
      value: tagId,
      onChange: setTagId,
      options: [
        { value: '', label: tr('inbox.allTags') },
        ...tags.map((t) => ({ value: t.id, label: departmentLabel(t, tags, me.workspaces) })),
      ],
    });
  }

  const query = useCallback(
    (cursor?: string) => {
      const p = new URLSearchParams({ view });
      if (workspaceId) p.set('workspaceId', workspaceId);
      if (department) p.set('department', department);
      if (tag) p.set('tagId', tag);
      if (cursor) p.set('cursor', cursor);
      return `/conversations?${p}`;
    },
    [view, workspaceId, department, tag],
  );

  const latestList = useRef(0);
  const loadList = useCallback(async () => {
    const mine = ++latestList.current;
    try {
      const page = await api<{ items: ConversationItem[]; nextCursor: string | null }>(query());
      // an answer of the view or filters just left
      if (mine !== latestList.current) return;
      setItems(page.items);
      setNextCursor(page.nextCursor);
      setListError(false);
    } catch {
      if (mine === latestList.current) setListError(true);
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
  const receives = useRef(false);
  receives.current = receivesByTurns(departments);
  const searchEvent = search.onEvent;
  const onEvent = useCallback(
    (e: RealtimeEvent) => {
      // who is viewing and the customer typing are for the open conversation only (57)
      if (e.conversationId && e.conversationId === selected) chatRef.current?.presence(e);
      if (e.kind === 'viewing' || e.kind === 'typing') return;
      if (e.kind === 'number') {
        void reloadNumbers();
        return;
      }
      // a deal change never touches the conversation list (09-sales criterion 15a, break H2)
      if (e.kind === 'deal' || e.kind === 'order') return;
      // sync progress is for the Numbers page only (28-history-progress criterion 8)
      if (e.kind === 'history') return;
      searchEvent(e);
      if (pending.current) clearTimeout(pending.current);
      pending.current = setTimeout(() => {
        void loadList();
        // my open conversations changed: maybe I reached the limit, or left it (criterion 23)
        if (receives.current) void loadDepartments();
      }, 150);
      // without an id, several changed or went: a number was removed (127-remove-number criterion 15)
      if (selected && (e.conversationId ?? selected) === selected) chatRef.current?.refresh();
      // a CRM edit (08-crm criterion 11) may have renamed the open conversation's contact
      if (e.kind === 'contact' && selected) chatRef.current?.refresh();
    },
    [loadList, loadDepartments, reloadNumbers, selected, searchEvent],
  );
  useRealtime(onEvent, () => {
    void loadList();
    search.rereadAll();
    void loadDepartments();
    chatRef.current?.refresh();
  });

  // Alt+↑ / Alt+↓ change conversation and "?" opens the list of shortcuts (criteria 13-15, 18, 19).
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    const id = matchShortcut(e, 'idle');
    if (
      id !== 'next-conversation' &&
      id !== 'prev-conversation' &&
      id !== 'help' &&
      id !== 'search'
    )
      return;
    if (!shortcutAllowed(id, placeOf(document.activeElement), dialogOpen())) return;
    if (id === 'help') {
      e.preventDefault();
      openHelp();
      return;
    }
    if (id === 'search') {
      e.preventDefault();
      search.input.current?.focus();
      search.input.current?.select();
      return;
    }
    // never over a draft, a file, a reply or a recording (criterion 13a)
    if (chatRef.current && !chatRef.current.canSwitch()) return;
    e.preventDefault();
    const dir = id === 'next-conversation' ? 'next' : 'prev';
    if (searching) {
      const to = search.found && neighbourTarget(targetsOf(search.found), openTarget, dir);
      if (to) openFound(to);
      return;
    }
    const next = neighbourConversation(
      (items ?? []).map((c) => c.id),
      selected,
      dir,
    );
    if (next) openChat(next);
  };
  useEffect(() => {
    const f = (e: KeyboardEvent) => onKey.current(e);
    document.addEventListener('keydown', f);
    return () => document.removeEventListener('keydown', f);
  }, []);

  return (
    <div className="app">
      <TopBar me={me} current="inbox" />
      <NumbersBanner me={me} numbers={numbers} />
      {stopped.map((d) => (
        <div className="banner" role="alert" key={d.id}>
          <span>{tr('inbox.notEverythingWasSentToD', { d: d.name, error: d.error })}</span>
          <button type="button" onClick={() => openChat(d.id)}>
            {tr('inbox.openConversation')}
          </button>
        </div>
      ))}
      <div className={`inbox${selected ? ' has-chat' : ''}`}>
        <section className="list" aria-label={tr('common.conversations')} data-tour="conversations">
          <div className="filters">
            <InboxFilters
              title={<h1>{tr('common.conversations')}</h1>}
              below={
                !lacksWorkspace(me) && <SearchField search={search} me={me} onEnter={openFirst} />
              }
              filters={searching ? [] : filters}
              open={filtersOpen}
              onOpen={setFiltersOpen}
            />
            {!searching && (
              <nav className="tabs" aria-label={tr('inbox.view')} data-tour="views">
                {views(tr).map((v) => (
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
            )}
            {!searching && receivesByTurns(departments) && (
              <div className="receiving">
                <Switch
                  label={tr('inbox.receiveConversations')}
                  checked={receiving}
                  busy={savingReceiving}
                  onChange={(on) => void toggleReceiving(on)}
                />
                <p className="muted" role="status">
                  {receivingError
                    ? tr('common.couldntSaveTryAgain')
                    : fullText(tr, departments, receiving)}
                </p>
              </div>
            )}
          </div>
          {!searching && phone && onboarding.steps && (
            <FirstStepsCard steps={onboarding.steps} onClose={onboarding.endSteps} />
          )}
          {lacksWorkspace(me) ? (
            <NoWorkspace />
          ) : searching ? (
            <SearchResults search={search} me={me} open={openTarget} onOpen={openFound} />
          ) : listError ? (
            <div className="empty">
              <p>{tr('inbox.couldntLoadTheConversations')}</p>
              <button type="button" onClick={() => void loadList()}>
                {tr('common.tryAgain')}
              </button>
            </div>
          ) : items === null ? (
            <ConversationsSkeleton />
          ) : items.length === 0 ? (
            <div className="empty" role="status">
              <Icon name="box" size={28} />
              <strong>
                {
                  {
                    mine: tr('inbox.youHaveNoConversationsInService'),
                    waiting: tr('inbox.nobodyWaiting'),
                    all: tr('inbox.noConversationsHere'),
                    resolved: tr('inbox.noResolvedConversations'),
                    groups: tr('inbox.noGroupsHere'),
                  }[view]
                }
              </strong>
              {view === 'all' && !workspaceId && !department && !tag ? (
                numbers?.length === 0 ? (
                  <a href="/numbers">{tr('inbox.seeWhatsappNumbers')}</a>
                ) : (
                  <span>{tr('inbox.newConversationsWillShowUpHere')}</span>
                )
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setView('all');
                    setWorkspaceId('');
                    setDepartment('');
                    setTagId('');
                  }}
                >
                  {tr('inbox.seeAllConversations')}
                </button>
              )}
            </div>
          ) : (
            <ul>
              {items.map((c) => (
                <li key={c.id}>
                  <ConversationRow
                    c={c}
                    me={me}
                    open={c.id === selected}
                    onOpen={() => openChat(c.id)}
                  />
                </li>
              ))}
              {nextCursor && (
                <li className="empty">
                  <button type="button" onClick={() => void loadMore()}>
                    {tr('common.loadMore')}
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
            at={at}
            me={me}
            departments={departments}
            botPref={botPref}
            onBotPrefChange={rememberBotPref}
            handle={chatRef}
            carried={draft.current?.id === selected ? draft.current : null}
            onMoved={moveTo}
            outbox={outbox}
            dealDrafts={dealDrafts}
            onShowShortcuts={openHelp}
            onBack={() => openChat(null)}
            onChanged={() => void loadList()}
          />
        ) : (
          <section className="chat placeholder" data-tour="chat">
            <QuietScene />
            {!phone && onboarding.steps && (
              <FirstStepsCard steps={onboarding.steps} onClose={onboarding.endSteps} />
            )}
            <div className="welcome">
              <h2>
                {items?.length === 0
                  ? tr('inbox.whatsappService')
                  : tr('inbox.chooseAConversation')}
              </h2>
              <p>
                {items?.length === 0
                  ? tr('inbox.openAConversationToAnswerThe')
                  : tr('inbox.selectAContactInTheList')}
              </p>
            </div>
          </section>
        )}
      </div>
      {help && <ShortcutsDialog onClose={closeHelp} />}
      {arrived && !selected && onboarding.welcome && (
        <Welcome onStart={onboarding.start} onClose={onboarding.end} />
      )}
      {onboarding.touring && <InboxTour me={me} onClose={onboarding.end} />}
    </div>
  );
}

function Chat({
  id,
  at,
  me,
  departments,
  botPref,
  onBotPrefChange,
  handle,
  carried,
  onMoved,
  outbox,
  dealDrafts,
  onShowShortcuts,
  onBack,
  onChanged,
}: {
  id: string;
  at: OpenAt;
  me: Me;
  departments: Department[];
  botPref: BotOnResolve;
  onBotPrefChange: (v: BotOnResolve) => void;
  handle: React.RefObject<ChatHandle | null>;
  /** What was being written in the conversation that was joined into this one. */
  carried: { text: string; note: boolean } | null;
  onMoved: (id: string, text: string, note: boolean) => void;
  outbox: Outbox<TimelineItem>;
  dealDrafts: DealDrafts;
  onShowShortcuts: () => void;
  onBack: () => void;
  onChanged: () => void;
}) {
  const tr = useT();
  const [detail, setDetail] = useState<Detail | null>(null);
  const contactId = detail?.contact?.id;
  const closedSales = useClosedSales(contactId);
  const [messages, setMessages] = useState<TimelineItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** It went with its number or its contact: nothing here can be used any more (127-remove-number). */
  const [gone, setGone] = useState(false);
  const phone = usePhone();
  const [text, setText] = useState(carried?.text ?? '');
  const [noteMode, setNoteMode] = useState(carried?.note ?? false);
  const written = useRef({ text, noteMode });
  written.current = { text, noteMode };
  const [replyTo, setReplyTo] = useState<TimelineItem | null>(null);
  const [transferring, setTransferring] = useState<{
    people: { id: string; name: string }[];
    departments: Department[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [askBot, setAskBot] = useState(false);
  const presence = useChatPresence(id);
  const [groupOpen, setGroupOpen] = useState(false);
  const closeGroup = useCallback(() => setGroupOpen(false), []);
  // beside the messages the panel is as the person left it; over them it starts closed (88 criterion 7)
  const docked = useDocked();
  const [panel, setPanel] = useState<PanelTab | null>(() =>
    docked ? readPanel(window.localStorage, me.user.id) : null,
  );
  const [panelAsked, setPanelAsked] = useState(false);
  const header = useRef<HTMLDivElement | null>(null);
  const showPanel = (tab: PanelTab | null) => {
    setPanelAsked(true);
    setPanel(tab);
    if (docked) writePanel(window.localStorage, me.user.id, tab);
  };
  const closePanel = (inside: boolean) => {
    if (inside) {
      const its = `[data-panel="${panel}"], [aria-haspopup="menu"]`;
      header.current?.querySelector<HTMLElement>(its)?.focus();
    }
    showPanel(null);
  };
  // Group mentions (24-wa-groups criterion 17): participants for the `@` list, what was picked.
  const [people, setPeople] = useState<GroupPanelData['participants']>([]);
  const picked = useRef<PickedMention[]>([]);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const isGroup = !!detail?.group;
  useEffect(() => {
    if (!isGroup) {
      setPeople([]);
      return;
    }
    api<GroupPanelData>(`/conversations/${id}/group`).then(
      (g) => setPeople(g.participants),
      () => setPeople([]),
    );
  }, [id, isGroup]);
  const chatScroll = useRef<ChatScrollHandle>(null);
  const timeline = useRef<HTMLDivElement | null>(null);
  // Older history (26-history-sync criteria 21, 22): the last state seen, and loads in flight.
  const historyState = useRef<HistoryView['state'] | null>(null);
  const loadingOlder = useRef(false);
  const askedHistory = useRef(false);
  // Every stored page is loaded: a refresh of the newest page no longer turns "older" back on
  // (review finding 1).
  const reachedTop = useRef(false);
  // When the person last moved the timeline themselves; the scroll to the bottom on open is not
  // a request (criterion 21, review finding 2).
  const userScrollAt = useRef(0);
  const timelineTop = useRef(0);
  const attachTimeline = useCallback((el: HTMLDivElement | null) => {
    timeline.current = el;
    if (!el || el.dataset.userScroll) return;
    el.dataset.userScroll = '1';
    const mark = () => {
      userScrollAt.current = Date.now();
    };
    for (const name of ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const) {
      el.addEventListener(name, mark, { passive: true });
    }
  }, []);
  // Opened at a message the search found (125-inbox-search S3): a stretch of the conversation, with
  // newer messages still to bring. `shown` changes with each stretch, so a late answer is left out.
  const [hasNewer, setHasNewer] = useState(false);
  const newer = useRef(false);
  const shown = useRef(0);
  const opening = useRef(false);
  const refreshAfter = useRef(false);
  const loadingNewer = useRef(false);
  const [landing, setLanding] = useState<OpenAt | null>(null);
  const [lit, setLit] = useState<OpenAt | null>(null);
  // its last message was not in view yet: until then nothing is marked as read (criterion 18)
  const endUnseen = useRef(false);
  const loadOlderRef = useRef<() => Promise<void>>(async () => undefined);
  useEffect(() => {
    // another conversation: its own history state (`id` is the reason this runs)
    void id;
    historyState.current = null;
    askedHistory.current = false;
    reachedTop.current = false;
    userScrollAt.current = 0;
  }, [id]);

  const showAtRef = useRef<(messageId: string | null) => Promise<void>>(async () => undefined);
  const readPausedUntil = useRef(0);
  const latestDetail = useRef<Detail | null>(null);
  const markRead = useCallback(
    async (d: Detail, trigger: boolean) => {
      if (endUnseen.current) return;
      if (!trigger && Date.now() < readPausedUntil.current) return;
      if (
        !shouldCallRead({
          visible: document.visibilityState === 'visible',
          unreadCount: d.unreadCount,
          whatsappUnread: d.whatsappUnread ?? 0,
        })
      )
        return;
      // A failed /read shows nothing and is not repeated by the refresh its own event causes;
      // the next trigger of criterion 16 tries again (criterion 16a, review finding 1).
      await api(`/conversations/${id}/read`, { method: 'POST' }).then(
        () => {
          readPausedUntil.current = 0;
        },
        () => {
          readPausedUntil.current = Date.now() + READ_RETRY_PAUSE_MS;
        },
      );
    },
    [id],
  );
  const showDetail = useCallback((d: Detail) => {
    latestDetail.current = d;
    setDetail(d);
    const before = historyState.current;
    historyState.current = d.history?.state ?? null;
    return before === 'requested' && historyState.current !== 'requested';
  }, []);
  /** The conversation is gone: joined into another one, or erased. */
  const cannotRead = useCallback(
    (err: unknown) => {
      const to = err instanceof ApiError && err.status === 404 ? err.body.movedTo : undefined;
      if (typeof to === 'string') {
        outbox.move(id, to);
        dealDrafts.move(id, to);
        onMoved(to, written.current.text, written.current.noteMode);
        return;
      }
      if (err instanceof ApiError && err.status === 404) {
        setGone(true);
        return;
      }
      setError(err instanceof ApiError ? errorText(tr, err.code) : errorText(tr, undefined));
    },
    [id, onMoved, outbox, dealDrafts, tr],
  );
  /** The message in the middle of the view: a stretch is read again around it. */
  const inTheMiddle = useCallback((): string | null => {
    const view = timeline.current?.getBoundingClientRect();
    if (!view) return null;
    const all = [...(timeline.current?.querySelectorAll<HTMLElement>('[data-message]') ?? [])];
    const half = view.top + view.height / 2;
    const el = all.find((m) => m.getBoundingClientRect().bottom >= half) ?? all.at(-1);
    return el?.dataset.message ?? null;
  }, []);
  const refresh = useCallback(
    async (trigger = false) => {
      // it may have asked before what changed now: this goes after it
      if (opening.current) {
        refreshAfter.current = true;
        return;
      }
      const mine = shown.current;
      const middle = newer.current ? inTheMiddle() : null;
      if (newer.current && !middle) return;
      try {
        const [d, page] = await Promise.all([
          api<Detail>(`/conversations/${id}`),
          api<{ items: TimelineItem[]; hasMore: boolean }>(
            `/conversations/${id}/messages${middle ? `?around=${middle}` : ''}`,
          ),
        ]);
        if (mine !== shown.current) return;
        // An answer from WhatsApp landed above what is shown: bring it in (criterion 22).
        if (showDetail(d)) {
          askedHistory.current = false;
          setTimeout(() => void loadOlderRef.current(), 0);
        }
        if (middle) {
          // never the newest ones right after an old one (125-inbox-search criterion 17)
          const now = new Map(page.items.map((m) => [m.id, m]));
          const from = page.items[0]?.createdAt ?? '';
          const to = page.items.at(-1)?.createdAt ?? '';
          setMessages((prev) =>
            (prev ?? []).flatMap((m) =>
              // one that is gone from between them was erased
              now.has(m.id) || m.createdAt <= from || m.createdAt >= to ? (now.get(m.id) ?? m) : [],
            ),
          );
          // the end was reached meanwhile: what changed may be after it
          if (!newer.current) void refresh();
        } else {
          setMessages((prev) => {
            // keep older pages already loaded
            const older = (prev ?? []).filter(
              (m) =>
                !page.items.some((p) => p.id === m.id) &&
                m.createdAt < (page.items[0]?.createdAt ?? ''),
            );
            return [...older, ...page.items];
          });
          setHasMore((h) => (reachedTop.current ? h : h || page.hasMore));
        }
        await markRead(d, trigger);
      } catch (err) {
        if (mine !== shown.current) return;
        // the message in the middle was erased: the conversation goes on at its end
        if (middle && err instanceof ApiError && err.status === 400) void showAtRef.current(null);
        else cannotRead(err);
      }
    },
    [id, inTheMiddle, showDetail, markRead, cannotRead],
  );

  /** Shows the conversation at a message, or at its end, in place of what is on screen. */
  const showAt = useCallback(
    async (messageId: string | null) => {
      shown.current += 1;
      const mine = shown.current;
      opening.current = true;
      if (messageId) endUnseen.current = true;
      try {
        const [d, page] = await Promise.all([
          api<Detail>(`/conversations/${id}`),
          api<{ items: TimelineItem[]; hasMore: boolean; hasNewer: boolean }>(
            `/conversations/${id}/messages${messageId ? `?around=${messageId}` : ''}`,
          ),
        ]);
        if (mine !== shown.current) return;
        opening.current = false;
        showDetail(d);
        const put = () => {
          newer.current = page.hasNewer;
          reachedTop.current = !page.hasMore;
          setHasNewer(page.hasNewer);
          setHasMore(page.hasMore);
          setMessages(page.items);
        };
        // what comes is not "new messages"
        if (chatScroll.current) chatScroll.current.hold(put);
        else put();
        // after it: `hold` keeps what was being read in place
        setLanding({ messageId });
      } catch (err) {
        if (mine !== shown.current) return;
        opening.current = false;
        // the message is not there any more: the conversation is
        if (messageId && err instanceof ApiError && err.status === 400) void showAt(null);
        else cannotRead(err);
      }
      if (refreshAfter.current && !opening.current) {
        refreshAfter.current = false;
        void refresh();
      }
    },
    [id, showDetail, cannotRead, refresh],
  );

  showAtRef.current = showAt;

  /** Its last message came into view, right after opening or by scrolling: now it is read. */
  const lookAtEnd = useCallback(() => {
    const view = timeline.current;
    // while another part is being opened, what is on screen is still the one before
    if (!endUnseen.current || opening.current || newer.current || !view) return;
    const last = [...view.querySelectorAll('[data-message]')].at(-1)?.getBoundingClientRect();
    if (last && last.bottom > view.getBoundingClientRect().bottom + END_SLACK_PX) return;
    endUnseen.current = false;
    if (latestDetail.current) void markRead(latestDetail.current, true);
  }, [markRead]);

  useLayoutEffect(() => {
    if (!landing || !timeline.current) return;
    if (landing.messageId) {
      const el = timeline.current.querySelector<HTMLElement>(
        `[data-message="${landing.messageId}"]`,
      );
      if (el) chatScroll.current?.land(el);
      setLit(landing);
    } else chatScroll.current?.toEnd();
    setLanding(null);
    lookAtEnd();
  }, [landing, lookAtEnd]);
  useEffect(() => {
    if (!lit) return;
    const off = setTimeout(() => setLit(null), FOUND_MS);
    return () => clearTimeout(off);
  }, [lit]);

  /** To the last message: loads it when only a stretch is here (criteria 16, 17). */
  function toLatest() {
    if (newer.current || opening.current) void showAt(null);
    else chatScroll.current?.toEnd();
  }

  async function loadNewer() {
    const last = messages?.at(-1);
    if (!last || !newer.current || loadingNewer.current || opening.current) return;
    loadingNewer.current = true;
    const mine = shown.current;
    try {
      const page = await api<{ items: TimelineItem[]; hasNewer: boolean }>(
        `/conversations/${id}/messages?after=${last.id}`,
      );
      if (mine !== shown.current) return;
      const add = () => {
        newer.current = page.hasNewer;
        setHasNewer(page.hasNewer);
        setMessages((prev) => [
          ...(prev ?? []),
          ...page.items.filter((m) => !(prev ?? []).some((p) => p.id === m.id)),
        ]);
      };
      if (chatScroll.current) chatScroll.current.hold(add);
      else add();
      lookAtEnd();
    } catch (err) {
      setError(err instanceof ApiError ? errorText(tr, err.code) : errorText(tr, undefined));
    } finally {
      loadingNewer.current = false;
    }
  }

  // The tab becoming visible again counts as reading (criterion 16).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  // what Alt+↑ / Alt+↓ in the inbox may do with this conversation (criterion 13a)
  const workRef = useRef<() => boolean>(() => true);
  useEffect(() => {
    handle.current = {
      refresh: () => void refresh(),
      canSwitch: () => workRef.current(),
      presence: presence.onEvent,
    };
    return () => {
      handle.current = null;
    };
  }, [handle, refresh, presence.onEvent]);

  const opened = useRef(false);
  const atMessage = useRef(false);
  useEffect(() => {
    if (at.messageId) void showAt(at.messageId);
    else if (!opened.current) void refresh(true);
    // its row in the list, chosen while the chat is at an old message
    else if (newer.current || opening.current) void showAt(null);
    else if (atMessage.current) chatScroll.current?.toEnd();
    opened.current = true;
    atMessage.current = !!at.messageId;
  }, [at, refresh, showAt]);

  async function loadOlder() {
    const first = messages?.[0];
    if (!first || loadingOlder.current) return;
    loadingOlder.current = true;
    const mine = shown.current;
    try {
      const page = await api<{ items: TimelineItem[]; hasMore: boolean }>(
        `/conversations/${id}/messages?before=${first.id}`,
      );
      if (mine !== shown.current) return;
      // the message the person was reading stays in place
      const add = () => {
        setMessages((prev) => [
          ...page.items.filter((m) => !(prev ?? []).some((p) => p.id === m.id)),
          ...(prev ?? []),
        ]);
        setHasMore(page.hasMore);
      };
      reachedTop.current = !page.hasMore;
      if (chatScroll.current) chatScroll.current.hold(add);
      else add();
    } catch (err) {
      setError(err instanceof ApiError ? errorText(tr, err.code) : errorText(tr, undefined));
    } finally {
      loadingOlder.current = false;
    }
  }
  loadOlderRef.current = loadOlder;

  /** Asks WhatsApp for older messages of this chat (26-history-sync criteria 21, 22). */
  async function requestHistory() {
    setError(null);
    try {
      const r = await api<{ history: HistoryView }>(`/conversations/${id}/history`, {
        method: 'POST',
      });
      historyState.current = r.history.state;
      setDetail((d) => (d ? { ...d, history: r.history } : d));
    } catch (err) {
      setError(err instanceof ApiError ? errorText(tr, err.code) : errorText(tr, undefined));
    }
  }

  /** Scrolling to the top loads the next page, then asks WhatsApp once (criterion 21). */
  function onTimelineScroll() {
    const el = timeline.current;
    if (!el) return;
    lookAtEnd();
    if (
      el.scrollTop > timelineTop.current &&
      el.scrollHeight - el.scrollTop - el.clientHeight < NEWER_PX
    )
      void loadNewer();
    // the chat also scrolls by itself, to follow: only a move up is the person's
    const up = el.scrollTop < timelineTop.current;
    timelineTop.current = el.scrollTop;
    if (!up || el.scrollTop > 40 || el.scrollHeight <= el.clientHeight) return;
    if (Date.now() - userScrollAt.current > 1500) return;
    if (hasMore) {
      void loadOlder();
      return;
    }
    const state = detail?.history?.state;
    if ((state === 'idle' || state === 'failed') && !askedHistory.current) {
      askedHistory.current = true;
      void requestHistory();
    }
  }

  async function act(path: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      setDetail(
        await api<Detail>(`/conversations/${id}/${path}`, { method: 'POST', body: body ?? {} }),
      );
      onChanged();
      await refresh();
      return true;
    } catch (err) {
      if (err instanceof ApiError)
        setError(errorText(tr, err.code, err.body.ownerName as string | undefined));
      else setError(errorText(tr, undefined));
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** "Return to Waiting" can be the only item of its menu, which then goes away with the focus. */
  async function release() {
    if (!(await act('release'))) return;
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const at = (which: string) => header.current?.querySelector<HTMLElement>(which);
      (at('button.primary') ?? at('button'))?.focus();
    });
  }

  /** "Resolve" (12-bot-resolve criteria 1, 5, 5a): ask, apply the remembered choice, or plain. */
  function resolve() {
    const choice = resolveChoice(botPref, detail?.bot);
    if (choice === 'ask') setAskBot(true);
    else void act('resolve', choice === 'plain' ? {} : { bot: choice === 'on' });
  }

  async function answerBot(bot: boolean, remember: boolean) {
    setAskBot(false);
    const ok = await act('resolve', { bot });
    // criterion 10: a failed resolve saves no preference
    if (!ok || !remember) return;
    const v: BotOnResolve = bot ? 'on' : 'off';
    try {
      await api('/me/preferences', { method: 'PATCH', body: { botOnResolve: v } });
      onBotPrefChange(v);
    } catch {
      setError(tr('inbox.theChoiceCouldntBeSaved'));
    }
  }

  async function openTransfer() {
    setError(null);
    try {
      const people = can?.transfer
        ? await api<{ id: string; name: string }[]>(`/conversations/${id}/assignees`)
        : [];
      setTransferring({ people, departments: moveTo });
    } catch (err) {
      setError(errorText(tr, err instanceof ApiError ? err.code : undefined));
    }
  }

  // each route keeps its own clientMessageId (32-chat-deals-ids criteria 4-7)
  const sendIds = useRef(new SendIds());
  // a send's request is running: Enter starts nothing and Alt+↑/↓ stays (31-enter-race 3, 4).
  // A ref, so a key handled before the next render already sees it.
  const sending = useRef(false);
  // the text of a send that failed with a 5xx or a network error, retried as it was
  const failedText = useRef<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  // The files of this conversation (59-inbox-media-v2): the list and the batch live in the outbox.
  usePhotoCheck(detail?.contact?.id);
  const draft = useSyncExternalStore(
    outbox.subscribe,
    () => outbox.get(id),
    () => undefined,
  );
  const files = draft?.files ?? [];
  const batch = draft?.sending ?? null;
  const accepted = draft?.accepted ?? 0;
  const lastAccepted = useRef(accepted);
  useEffect(() => {
    if (lastAccepted.current === accepted) return;
    lastAccepted.current = accepted;
    onChanged();
    void refresh();
  });
  // a file whose answer was lost leaves the list once the timeline shows it (criterion 15)
  const running = batch !== null;
  useEffect(() => {
    if (running || !messages) return;
    outbox.settle(id, new Set(messages.flatMap((m) => m.clientMessageId ?? [])));
  }, [outbox, id, messages, running]);
  const unseen = draft?.unseen ?? false;
  useEffect(() => {
    if (unseen) outbox.seen(id);
  }, [outbox, id, unseen]);
  // Text, quote and id that come back from the batch; never into an internal note.
  const returned = draft?.returned ?? null;
  useLayoutEffect(() => {
    if (!returned || noteMode) return;
    const back = outbox.takeReturned(id);
    if (!back) return;
    setText((cur) => inFront(back.text, cur));
    picked.current = [...back.picks, ...picked.current];
    if (back.quote) setReplyTo((cur) => cur ?? back.quote);
    if (back.retry) {
      sendIds.current.keepText(back.retry.clientMessageId);
      failedText.current = back.retry.text;
    }
  }, [outbox, id, returned, noteMode]);
  // leaving with files here keeps the text typed beside them
  const typed = useRef('');
  typed.current = noteMode ? '' : text;
  useEffect(
    () => () => {
      const failed = failedText.current;
      const retry =
        failed === null ? null : { text: failed, clientMessageId: sendIds.current.text(true) };
      outbox.keepText(id, typed.current, picked.current, retry);
    },
    [outbox, id],
  );

  /** Adds files that were picked, pasted or dropped, or says why not (criteria 12, 17, 18). */
  function attach(list: File[], folders = 0) {
    if (!detail || (!list.length && !folders)) return;
    const block = attachBlock(tr, {
      noteMode,
      canReply: detail.canAct.reply && !groupBlock(tr, detail.group ?? null),
      recording: recorder !== 'idle',
      sending: busy || !!outbox.get(id)?.sending,
      dialog: dialogOpen(),
    });
    if (block) {
      if (block.line) setError(block.line);
      return;
    }
    setError(null);
    const r = acceptFiles(tr, outbox.get(id)?.files.length ?? 0, list, folders);
    outbox.add(id, conversationLabel(tr, detail), r.files, r.message);
    focusBox();
  }

  // Dragging files over the conversation (criterion 18). `dragleave` also fires between two
  // elements inside it, so the overlay goes only when no `dragover` follows.
  const [dragging, setDragging] = useState(false);
  const dragEnd = useRef<ReturnType<typeof setTimeout> | null>(null);
  function dragOver(e: React.DragEvent) {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    if (dragEnd.current) clearTimeout(dragEnd.current);
    dragEnd.current = null;
    e.dataTransfer.dropEffect = 'copy';
    if (mayAttach !== dragging) setDragging(mayAttach);
  }
  function dragLeave() {
    if (dragEnd.current) clearTimeout(dragEnd.current);
    dragEnd.current = setTimeout(() => setDragging(false), 120);
  }
  function dropFiles(e: React.DragEvent) {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    setDragging(false);
    const d = droppedFiles(e.dataTransfer);
    attach(d.files, d.folders);
  }

  /** Uploads a voice note recorded for the conversation `to` (criteria 16, 21, 22 of 04). */
  async function sendVoiceNote(blob: Blob, to: string): Promise<void> {
    // its own id, never a failed text's (32: 5)
    const clientMessageId = sendIds.current.file(blob);
    outbox.clearError(id);
    toLatest();
    sending.current = true;
    setBusy(true);
    setError(null);
    let ok = false;
    try {
      await uploadFile(`/conversations/${to}/media`, blob, {
        kind: 'voice',
        clientMessageId,
        ...(replyTo ? { quotedMessageId: replyTo.id } : {}),
      });
      sendIds.current.fileDone(blob, false);
      setReplyTo(null);
      onChanged();
      ok = true;
    } catch (err) {
      sendIds.current.fileDone(blob, keepIdAfter(err));
      setError(outboxDeps(tr).explain(err));
    } finally {
      // the composer is free once the api answered, not after the refresh (31-enter-race 3)
      sending.current = false;
      flushSync(() => setBusy(false));
      focusBox('if-allowed');
    }
    if (ok) await refresh();
  }

  // The voice note behind the primary button (10-chat-voice-deals S1): recorded for this
  // conversation, sent once, stopped when the conversation closes (criteria 3-9b).
  const [recorder, setRecorder] = useState<RecorderState>('idle');
  const [seconds, setSeconds] = useState(0);
  const voice = useRef<VoiceSession | null>(null);
  const sendVoice = useRef<(blob: Blob, to: string) => void>(() => {});
  sendVoice.current = (blob, to) => void sendVoiceNote(blob, to);
  useEffect(() => {
    const v = new VoiceSession(browserVoiceDeps(), {
      onChange: setRecorder,
      onError: (unavailable) => setError(unavailable ? tr('inbox.microphoneUnavailable') : null),
      onSend: (blob, to) => sendVoice.current(blob, to),
    });
    voice.current = v;
    return () => v.dispose();
  }, [tr]);
  useEffect(() => {
    if (recorder !== 'recording') {
      setSeconds(0);
      return;
    }
    const began = voice.current?.startedAt ?? Date.now();
    const t = setInterval(() => setSeconds(Math.floor((Date.now() - began) / 1000)), 250);
    return () => clearInterval(t);
  }, [recorder]);

  const action = composerAction({
    noteMode,
    text,
    hasFile: files.length > 0 || running,
    recorder,
  });
  // Replies blocked in a group the number left or where only admins write; notes stay (20, 34).
  const blocked = groupBlock(tr, detail?.group ?? null);
  const primaryDisabled = composerDisabled({
    action,
    busy: busy || running,
    canReply: !!detail?.canAct.reply && !blocked,
    text,
    recorder,
  });

  // Focus (criteria 1-5a, 7): the box takes the cursor back after the gestures below. A request
  // that settles later takes it back only if focus is still in the composer or on the page body.
  const box = useRef<HTMLTextAreaElement | null>(null);
  const primaryButton = useRef<HTMLButtonElement | null>(null);
  const wantFocus = useRef<'now' | 'if-allowed' | null>(null);
  const [, setFocusTick] = useState(0);
  const focusBox = useCallback((mode: 'now' | 'if-allowed' = 'now') => {
    wantFocus.current = mode;
    setFocusTick((t) => t + 1);
  }, []);
  useEffect(() => {
    const mode = wantFocus.current;
    const el = box.current;
    if (!mode || !el) return;
    if (el.disabled) {
      // still recording or sending: wait for the box; otherwise it cannot take the cursor
      if (recorder === 'idle' && !busy) wantFocus.current = null;
      return;
    }
    wantFocus.current = null;
    if (mode === 'if-allowed' && !mayRefocus(placeOf(document.activeElement))) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });
  // the batch ended: show what it sent, and give the cursor back
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current === running) return;
    wasRunning.current = running;
    if (running) return;
    void refresh();
    focusBox('if-allowed');
  }, [running, refresh, focusBox]);
  // recording: the primary button ("Send") takes focus so Enter sends; afterwards the box
  const wasRecording = useRef(false);
  useEffect(() => {
    if (recorder === 'recording') {
      wasRecording.current = true;
      if (mayRefocus(placeOf(document.activeElement))) primaryButton.current?.focus();
    } else if (recorder === 'idle' && wasRecording.current) {
      wasRecording.current = false;
      focusBox('if-allowed');
    }
  }, [recorder, focusBox]);

  function primary() {
    if (action === 'record') void voice.current?.start(id);
    else if (action === 'send-voice') voice.current?.finish(true);
    else void send();
  }

  /** "Transcribe" of an audio (27-audio-transcription criterion 23): error text or null. */
  async function transcribe(messageId: string): Promise<string | null> {
    try {
      await api(`/messages/${messageId}/transcription`, { method: 'POST' });
      await refresh();
      return null;
    } catch (err) {
      return transcriptionErrorText(tr, err instanceof ApiError ? err.code : undefined);
    }
  }

  /** "Download" / "Try again" (24-wa-groups 29, 59 criterion 4): the timeline shows the file once stored. */
  async function fetchMedia(messageId: string) {
    setError(null);
    try {
      await api(`/messages/${messageId}/media/fetch`, { method: 'POST' });
      await refresh();
    } catch (err) {
      setError(errorText(tr, err instanceof ApiError ? err.code : undefined));
    }
  }

  async function send() {
    // the box stays editable while sending: Enter during a send starts nothing (criterion 2 of
    // 17, 31-enter-race criterion 3)
    if (recorder !== 'idle' || busy || sending.current || outbox.get(id)?.sending) return;
    if (heldBySlash()) return;
    const hasText = !!text.trim();
    if (files.length && !noteMode) {
      sendBatch();
      return;
    }
    if (!hasText) return;
    // a retry posts only what failed; what was typed after it stays (review finding 1 of 17).
    // The posted text leaves the box now, before the request: a key typed meanwhile is never
    // mixed with it, and a failure puts it back in front (31-enter-race criteria 1, 2).
    const pick = takeText(text, failedText.current);
    flushSync(() => setText(pick.rest));
    await postText(pick);
  }

  /** Sends the files, with the text as a caption or after them (59-inbox-media-v2 criterion 13). */
  function sendBatch() {
    if (!detail) return;
    const words = (taken: string, posted: string): Words => ({
      taken,
      picks: picked.current,
      ...(isGroup
        ? encodeMentions(posted, picked.current)
        : { text: posted, mentions: [], mentionAll: false }),
    });
    const whole = text.trim() ? words(text, text.trim()) : null;
    const pick = takeText(text, failedText.current);
    let caption: Words | null = null;
    let own: OwnText | null = null;
    let rest = whole ? '' : text;
    // a text whose answer was lost may be with the customer already: it only goes again as itself
    if (whole && !pick.retry && outbox.carriesText(id, whole.text)) caption = whole;
    else if (whole) {
      rest = pick.rest;
      own = {
        ...words(pick.taken, pick.posted),
        posted: pick.posted,
        clientMessageId: sendIds.current.text(pick.retry),
        retry: pick.retry,
      };
    }
    if (whole) {
      // the batch holds the text and its id from here; what does not go comes back with them
      picked.current = picksIn(rest, picked.current);
      failedText.current = null;
      sendIds.current.textDone(false);
    }
    const quote = replyTo;
    // it leaves the box at the press, like any text (31-enter-race criterion 1)
    flushSync(() => {
      setText(rest);
      setReplyTo(null);
      setError(null);
    });
    toLatest();
    void outbox.start(id, conversationLabel(tr, detail), { caption, own, quote });
    focusBox('if-allowed');
  }

  /** Posts a text already taken out of the box; a failure puts it back (31-enter-race 2). */
  async function postText(pick: ReturnType<typeof takeText>) {
    const clientMessageId = sendIds.current.text(pick.retry);
    failedText.current = null;
    const posted = pick.posted;
    const sentPicks = picked.current;
    outbox.clearError(id);
    const encoded =
      isGroup && !noteMode
        ? encodeMentions(posted, sentPicks)
        : { text: posted, mentions: [], mentionAll: false };
    toLatest();
    sending.current = true;
    flushSync(() => {
      setBusy(true);
      setError(null);
    });
    let ok = false;
    try {
      await api(`/conversations/${id}/messages`, {
        method: 'POST',
        body: {
          text: encoded.text,
          clientMessageId,
          ...(noteMode ? { note: true } : {}),
          ...(replyTo && !noteMode ? { quotedMessageId: replyTo.id } : {}),
          ...(encoded.mentions.length ? { mentions: encoded.mentions } : {}),
          ...(encoded.mentionAll ? { mentionAll: true } : {}),
        },
      });
      // mentions picked while the request ran belong to the next message
      picked.current = [
        ...picksIn(pick.rest, sentPicks),
        ...picked.current.filter((m) => !sentPicks.includes(m)),
      ];
      setReplyTo(null);
      sendIds.current.textDone(false);
      onChanged();
      ok = true;
    } catch (err) {
      // the text comes back; a retry reuses the same clientMessageId (criterion 19)
      flushSync(() => setText((cur) => restoreText(pick.taken, cur)));
      const keep = keepIdAfter(err);
      sendIds.current.textDone(keep);
      if (keep) failedText.current = posted;
      setError(
        err instanceof ApiError
          ? errorText(tr, err.code, err.body.ownerName as string | undefined)
          : errorText(tr, undefined),
      );
    } finally {
      // the composer is free once the api answered, not after the refresh (31-enter-race 3)
      sending.current = false;
      flushSync(() => setBusy(false));
      focusBox('if-allowed');
    }
    if (ok) await refresh();
  }

  const can = detail?.canAct;
  // 58-inbox-queues criterion 5: the other departments of the workspace; the same one is "Return"
  const moveTo = can?.department
    ? departments.filter(
        (q) =>
          q.workspaceId === detail?.workspace.id &&
          !(detail?.status === 'waiting' && q.id === detail.department?.id),
      )
    : [];
  // 75-queue-bot: a department's bot stays out of groups and of who has bots off, and does not restart
  const botMayAnswer = (departmentId: string) =>
    !isGroup &&
    !detail?.bot?.off &&
    !detail?.bot?.contactDisabled &&
    !(detail?.owner.type === 'bot' && detail.department?.id === departmentId);
  const mayAttach =
    !noteMode && !!can?.reply && !blocked && recorder === 'idle' && !busy && !running;
  const boxDisabled = recorder !== 'idle' || (!noteMode && (!can?.reply || !!blocked));
  // the customer sees "typing…" while a message is written here (AD-078)
  const ownTyping = useOwnTyping(id, typesToCustomer(text, noteMode, boxDisabled));
  const options: MentionOption[] =
    mention && isGroup && !noteMode ? mentionOptions(tr, people, mention.query) : [];
  // Quick replies (57-inbox-replies criteria 6-9): the list `/` opens, or the button's own.
  const quick = useQuickReplies(detail?.workspace.id);
  const [quickIndex, setQuickIndex] = useState(0);
  const [quickClosed, setQuickClosed] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [polling, setPolling] = useState(false);
  // outlives the dialog: the same poll written again after no answer keeps its id
  const pollIds = useRef(new ContentId());
  const quickState = quick.list ? 'ready' : quick.failed ? 'failed' : 'loading';
  const slash = noteMode || boxDisabled || quickClosed === text ? null : quickQuery(text);
  const slashOptions = slash !== null && !picker ? quickOptions(quick.list ?? [], slash) : [];
  const slashOpen =
    slash !== null && !picker && (slashOptions.length > 0 || quickState !== 'ready');
  /** Puts a reply over the `/word`, or at the caret as it is now, keeping what was typed. */
  function pickReply(r: QuickReply) {
    const caret = quickQuery(text) === null ? (box.current?.selectionEnd ?? text.length) : null;
    const filled = fillReply(r.text, {
      contact: detail?.contact?.customerName ?? null,
      attendant: me.user.name,
    });
    const next = insertReply(text, caret, filled);
    if (!next) {
      setError(tr('inbox.theMessageWouldGoOver4096'));
      return;
    }
    flushSync(() => {
      setText(next.text);
      setPicker(false);
      setQuickClosed(next.text);
    });
    box.current?.focus();
    box.current?.setSelectionRange(next.caret, next.caret);
  }
  /** Whether the box holds a `/word` that must not go to the customer as it is (criterion 7). */
  function heldBySlash(): boolean {
    const query = noteMode ? null : quickQuery(text);
    const found =
      query === null || quickClosed === text ? [] : quickOptions(quick.list ?? [], query);
    const what = slashSend({ query, loaded: quickState === 'ready', options: found.length });
    if (what === 'send') return false;
    const r = found[quickIndex] ?? found[0];
    if (what === 'pick' && r) pickReply(r);
    else setQuickClosed(null);
    return true;
  }
  function pickMention(o: MentionOption) {
    if (!mention) return;
    const r = insertMention(text, mention, o);
    // Every pick is kept, in order: two people with the same name stay two mentions (review F3).
    picked.current = [...picked.current, { token: r.token, jid: o.kind === 'all' ? null : o.jid }];
    // Commit the new text now and put the caret after the mention before the next key arrives,
    // so fast typing right after a pick lands after the mention, not inside it.
    flushSync(() => {
      setText(r.text);
      setMention(null);
    });
    box.current?.focus();
    box.current?.setSelectionRange(r.caret, r.caret);
  }
  workRef.current = () =>
    canSwitchConversation({
      text,
      hasFile: files.length > 0,
      replying: !!replyTo && !noteMode,
      recording: recorder !== 'idle',
      sending: sending.current || running,
    });

  // opening the conversation on a desktop puts the cursor in the box (criterion 4)
  const openedFocus = useRef(false);
  useEffect(() => {
    if (openedFocus.current || !detail) return;
    openedFocus.current = true;
    const fine = window.matchMedia?.('(pointer: fine)').matches ?? false;
    if (focusOnOpen({ finePointer: fine, boxEnabled: !boxDisabled })) focusBox();
  });

  // The composer's shortcuts (criteria 6, 8, 9, 14, 18, 19).
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    const id = matchShortcut(e, recorder === 'idle' ? 'idle' : 'recording');
    if (!id || !shortcutAllowed(id, placeOf(document.activeElement), dialogOpen())) return;
    if (id === 'record') {
      e.preventDefault();
      if (action === 'record' && !primaryDisabled) primary();
    } else if (id === 'cancel-recording' || id === 'cancel-reply') {
      const what = escapeAction({
        recording: recorder !== 'idle',
        replying: !!replyTo && !noteMode,
      });
      if (!what) return;
      e.preventDefault();
      if (what === 'cancel-recording') voice.current?.finish(false);
      else {
        setReplyTo(null);
        focusBox();
      }
    } else if (id === 'attach') {
      e.preventDefault();
      if (mayAttach) fileInput.current?.click();
    } else if (id === 'focus-box') {
      e.preventDefault();
      focusBox();
    }
  };
  useEffect(() => {
    const f = (e: KeyboardEvent) => onKey.current(e);
    document.addEventListener('keydown', f);
    return () => document.removeEventListener('keydown', f);
  }, []);
  const actions = (() => {
    if (!detail || !can) return [];
    const list: {
      label: string;
      run: () => void;
      primary?: boolean;
      resolves?: boolean;
      seldom?: boolean;
    }[] = [];
    if (can.take) {
      list.push({
        label: detail.status === 'resolved' ? tr('inbox.reopen') : tr('inbox.take'),
        run: () => void act('take'),
        primary: true,
      });
    }
    if (can.transfer || moveTo.length > 0)
      list.push({ label: tr('inbox.transfer'), run: () => void openTransfer() });
    if (can.release) {
      list.push({
        label: tr('inbox.returnToWaiting'),
        run: () => void release(),
        seldom: true,
      });
    }
    if (can.resolve) list.push({ label: tr('inbox.resolve'), run: resolve, resolves: true });
    return list;
  })();

  // 48-screen-layout criterion 21: on a phone the header keeps the primary action and puts every
  // other one in "More options"; on a computer that menu has what is seldom used (95 criterion 2).
  const phonePrimary = actions.find((a) => a.primary) ?? actions.find((a) => a.resolves);
  const phoneMenu: MenuItem[] = [];
  const deskMenu: MenuItem[] = [];
  const goingOn = closedSales.list?.goingOn ?? 0;
  const salesLabel = salesButtonLabel(tr, goingOn);
  if (detail?.contact) {
    phoneMenu.push(
      { id: 'contact', label: tr('common.contact'), onSelect: () => showPanel('contact') },
      { id: 'sales', label: salesLabel, onSelect: () => showPanel('sales') },
    );
  }
  if (detail?.group) {
    phoneMenu.push({ id: 'panel', label: tr('common.group'), onSelect: () => setGroupOpen(true) });
  }
  for (const a of actions) {
    const item = { id: a.label, label: a.label, onSelect: a.run, disabled: busy };
    if (a !== phonePrimary) phoneMenu.push(item);
    if (a.seldom) deskMenu.push(item);
  }
  if (gone || !detail || !messages) {
    if (!gone && !error) return <ChatSkeleton onBack={onBack} phone={phone} />;
    if (gone) {
      return (
        <section className="chat placeholder">
          <EmptyState icon="chat" title={tr('inbox.conversationGone')}>
            {phone && (
              <button type="button" onClick={onBack}>
                {tr('inbox.backToConversations')}
              </button>
            )}
          </EmptyState>
        </section>
      );
    }
    return (
      <section className="chat placeholder">
        <button type="button" className="back" onClick={onBack}>
          {tr('inbox.backToConversations')}
        </button>
        <p>{error}</p>
      </section>
    );
  }

  const ownerLine =
    detail.status === 'open'
      ? tr('inbox.inServiceWithValue', {
          value:
            detail.owner.id === me.user.id
              ? tr('inbox.you')
              : (detail.owner.name ?? tr('inbox.someone')),
        })
      : statusLabels(tr)[detail.status];

  const others = (transferring?.people ?? []).filter((u) => u.id !== detail.owner.id);
  const typing = typingText(tr, presence.typing);
  const viewing = viewersText(
    tr,
    presence.viewers.map((v) => v.name),
  );

  return (
    <section
      className="chat"
      aria-label={tr('common.conversation')}
      onDragEnter={dragOver}
      onDragOver={dragOver}
      onDragLeave={dragLeave}
      onDrop={dropFiles}
    >
      {dragging && (
        <div className="drop-here" aria-hidden="true">
          <Icon name="attach" size={28} />
          <strong>{tr('inbox.dropToAttach')}</strong>
        </div>
      )}
      <header>
        <button type="button" className="back" onClick={onBack}>
          <Icon name="back" />
          <span className="sr">{tr('common.conversations')}</span>
        </button>
        <ContactAvatar name={conversationLabel(tr, detail)} photo={photoSrc(detail.contact)} />
        <div className="contact">
          <h2>
            {detail.contact && !detail.group ? (
              <a
                className="contact-link"
                href={`/contacts/${detail.contact.id}`}
                title={tr('inbox.seeContact')}
              >
                {conversationLabel(tr, detail)}
              </a>
            ) : (
              conversationLabel(tr, detail)
            )}{' '}
            {detail.group && <span className="group-badge">{tr('common.group')}</span>}
          </h2>
          <div className="sub">
            {typing ? <span className="typing">{typing}</span> : null}
            {typing ? ' · ' : ''}
            {detail.group ? `${participantsLabel(tr, detail.group.size)} · ` : ''}
            {detail.contact?.phone && detail.contact.name
              ? `${phoneLabel(tr, detail.contact.phone)} · `
              : ''}
            {severalWorkspaces(me) ? `${detail.workspace.name} · ` : ''}
            {detail.number.label}
            {detail.department
              ? tr('inbox.inDepartment', { department: detail.department.name })
              : ''}{' '}
            <span className="owner">{ownerLine}</span>
          </div>
          <div className="viewers" role="status">
            {viewing}
          </div>
        </div>
        {phone ? (
          <div className="actions" ref={header}>
            {phonePrimary && (
              <button
                type="button"
                className={phonePrimary.primary ? 'primary' : undefined}
                disabled={busy}
                onClick={phonePrimary.run}
              >
                {phonePrimary.resolves && <Icon name="tick" size={16} />}
                {phonePrimary.label}
              </button>
            )}
            {phoneMenu.length > 0 && <Menu label={tr('inbox.moreOptions')} items={phoneMenu} />}
          </div>
        ) : (
          <div className="actions" ref={header}>
            {detail.contact && (
              <>
                <button
                  type="button"
                  data-panel="contact"
                  aria-expanded={panel === 'contact'}
                  className={panel === 'contact' ? 'pressed' : undefined}
                  onClick={() => showPanel(panel === 'contact' ? null : 'contact')}
                >
                  <Icon name="contacts" size={16} />
                  {tr('common.contact')}
                </button>
                <button
                  type="button"
                  data-panel="sales"
                  aria-expanded={panel === 'sales'}
                  aria-label={salesLabel}
                  className={panel === 'sales' ? 'chat-sales-button pressed' : 'chat-sales-button'}
                  onClick={() => showPanel(panel === 'sales' ? null : 'sales')}
                >
                  <Icon name="sales" size={16} />
                  {tr('sales.sales')}
                  {goingOn > 0 && (
                    <span className="count-badge" aria-hidden="true">
                      {goingOn}
                    </span>
                  )}
                </button>
              </>
            )}
            {detail.group && (
              <button
                type="button"
                aria-expanded={groupOpen}
                className={groupOpen ? 'pressed' : undefined}
                onClick={() => setGroupOpen((v) => !v)}
              >
                <Icon name="contacts" size={16} />
                {tr('common.group')}
              </button>
            )}
            <Sep />
            {actions
              .filter((a) => !a.seldom)
              .map((a) => (
                <button
                  key={a.label}
                  type="button"
                  className={a.primary ? 'primary' : undefined}
                  disabled={busy}
                  onClick={a.run}
                >
                  {a.resolves && <Icon name="tick" size={16} />}
                  {a.label}
                </button>
              ))}
            {deskMenu.length > 0 && <Menu label={tr('inbox.moreOptions')} items={deskMenu} />}
          </div>
        )}
      </header>
      {groupOpen && detail.group && <GroupPanel conversationId={detail.id} onClose={closeGroup} />}
      <div className="chat-body">
        <div className="chat-main">
          <ChatScroll
            className={at.messageId ? 'timeline at-message' : 'timeline'}
            scrollerRef={attachTimeline}
            onScroll={onTimelineScroll}
            chat={chatScroll}
            newest={newestOf(messages, me.user.id)}
            onLatest={hasNewer ? toLatest : undefined}
            onJump={() => focusBox()}
          >
            {hasMore ? (
              <button
                type="button"
                onClick={() => void loadOlder()}
                style={{ alignSelf: 'center' }}
              >
                {tr('inbox.earlierMessages')}
              </button>
            ) : (
              detail.history && (
                <HistoryTop state={detail.history.state} onRequest={() => void requestHistory()} />
              )
            )}
            {messages.map((m, i) => (
              <Fragment key={m.id}>
                <DayLine at={m.createdAt} before={messages[i - 1]?.createdAt} />
                <Bubble
                  m={m}
                  found={lit?.messageId === m.id}
                  showSender={
                    !!m.sender &&
                    (messages[i - 1]?.sender?.jid !== m.sender.jid ||
                      messages[i - 1]?.kind === 'event')
                  }
                  onDownload={() => void fetchMedia(m.id)}
                  onTranscribe={() => transcribe(m.id)}
                  onReply={
                    !noteMode && can?.reply
                      ? () => {
                          setReplyTo(m);
                          focusBox();
                        }
                      : undefined
                  }
                />
              </Fragment>
            ))}
            {hasNewer && (
              <button
                type="button"
                onClick={() => void loadNewer()}
                style={{ alignSelf: 'center' }}
              >
                {tr('inbox.laterMessages')}
              </button>
            )}
          </ChatScroll>
          <div className={`composer${noteMode ? ' note-mode' : ''}`}>
            {ownTyping.shown && !noteMode && (
              <p className="own-typing" aria-live="polite">
                {tr('inbox.theCustomerSeesTyping')}
              </p>
            )}
            {(error || draft?.error) && (
              <p className="error" role="alert">
                {error ?? draft?.error}
              </p>
            )}
            {replyTo && !noteMode && (
              <div className="replying">
                <span>
                  {tr('inbox.replyingToText', {
                    text: replyTo.text ?? kindLabel(tr, replyTo) ?? '',
                  })}
                </span>
                <Tip label={tr('inbox.cancelReply')} shortcut="cancel-reply">
                  <button
                    type="button"
                    className="link"
                    aria-keyshortcuts={ariaKeys('cancel-reply')}
                    onClick={() => {
                      setReplyTo(null);
                      focusBox();
                    }}
                  >
                    {tr('inbox.cancel')}
                  </button>
                </Tip>
              </div>
            )}
            {blocked && !noteMode && (
              <p className="group-blocked" role="status">
                {blocked}
              </p>
            )}
            {options.length > 0 && (
              <div
                id="mention-list"
                className="mention-list"
                role="listbox"
                aria-label={tr('inbox.mention')}
              >
                {options.map((o, i) => (
                  <div
                    key={o.kind === 'all' ? 'all' : o.jid}
                    role="option"
                    tabIndex={-1}
                    aria-selected={i === mentionIndex}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pickMention(o);
                    }}
                  >
                    <strong>{o.label}</strong>
                    {o.kind === 'all' ? (
                      <span className="muted"> {tr('inbox.mentionEveryoneInTheGroup')}</span>
                    ) : (
                      o.phone && o.phone !== o.label && <span className="muted"> {o.phone}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
            {slashOpen && (
              <QuickReplyList
                id="quick-list"
                options={slashOptions}
                index={quickIndex}
                state={quickState}
                onPick={pickReply}
                onRetry={() => void quick.load()}
              />
            )}
            {picker && !noteMode && !boxDisabled && (
              <QuickReplyPicker
                list={quick.list ?? []}
                state={quickState}
                canManage={me.workspaces.some(
                  (c) => c.id === detail.workspace.id && c.role === 'admin',
                )}
                onPick={pickReply}
                onRetry={() => void quick.load()}
                onClose={() => {
                  setPicker(false);
                  focusBox();
                }}
              />
            )}
            <textarea
              ref={box}
              title={tr('inbox.enterToSendShiftEnterFor')}
              aria-label={noteMode ? tr('inbox.internalNote') : tr('inbox.message')}
              placeholder={
                noteMode
                  ? tr('inbox.internalNoteOnlyTheTeamSees')
                  : blocked
                    ? tr('inbox.blockedYouCanLeaveAnInternal', { blocked })
                    : can?.reply
                      ? tr('inbox.writeAMessage')
                      : tr('inbox.someoneElseIsHandlingThisYou')
              }
              value={text}
              maxLength={4096}
              onPaste={(e) => {
                if (!pasteAttaches(e.clipboardData)) return;
                e.preventDefault();
                attach(Array.from(e.clipboardData.files));
              }}
              onChange={(e) => {
                setText(e.target.value);
                ownTyping.keystroke();
                setQuickClosed(null);
                setQuickIndex(0);
                if (e.target.value === '/' && !noteMode) void quick.load();
                if (isGroup && !noteMode) {
                  setMention(mentionQuery(e.target.value, e.target.selectionStart ?? 0));
                  setMentionIndex(0);
                }
              }}
              aria-autocomplete="list"
              aria-controls={
                options.length ? 'mention-list' : slashOptions.length ? 'quick-list' : undefined
              }
              aria-activedescendant={slashOptions.length ? `quick-list-${quickIndex}` : undefined}
              onKeyDown={(e) => {
                // The `/` list (57-inbox-replies criterion 7): Enter picks and never sends.
                if (slashOpen) {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setQuickClosed(text);
                    return;
                  }
                  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && slashOptions.length) {
                    e.preventDefault();
                    const step = e.key === 'ArrowDown' ? 1 : -1;
                    setQuickIndex((i) => (i + step + slashOptions.length) % slashOptions.length);
                    return;
                  }
                  if (e.key === 'Tab' && !e.shiftKey && heldBySlash()) {
                    e.preventDefault();
                    return;
                  }
                }
                // The `@` list (criterion 17): arrows move, Enter or Tab picks, Escape closes.
                if (options.length) {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    const step = e.key === 'ArrowDown' ? 1 : -1;
                    setMentionIndex((i) => (i + step + options.length) % options.length);
                    return;
                  }
                  if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault();
                    const o = options[mentionIndex] ?? options[0];
                    if (o) pickMention(o);
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setMention(null);
                    return;
                  }
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              disabled={boxDisabled}
            />
            {batch && (
              <p className="batch" role="status">
                {batchText(tr, batch)}
              </p>
            )}
            {files.length > 0 && !noteMode && (
              <AttachmentList
                files={files}
                disabled={running}
                onSendAs={(key, as) => {
                  // focus stays on the choice: the arrow keys change it one step at a time
                  outbox.setAs(id, key, as);
                }}
                onRemove={(key) => {
                  setError(null);
                  outbox.remove(id, key);
                  focusBox();
                }}
              />
            )}
            <div className="bar">
              {!noteMode && recorder === 'idle' && (
                <>
                  <input
                    ref={fileInput}
                    type="file"
                    hidden
                    multiple
                    aria-label={tr('inbox.files')}
                    onChange={(e) => {
                      const picks = Array.from(e.target.files ?? []);
                      // the same file may be picked again after it was removed
                      e.target.value = '';
                      attach(picks);
                    }}
                  />
                  <Tip label={tr('inbox.attachFile')} shortcut="attach">
                    <button
                      type="button"
                      aria-label={tr('inbox.attachFile')}
                      aria-keyshortcuts={ariaKeys('attach')}
                      disabled={!mayAttach}
                      onClick={() => fileInput.current?.click()}
                    >
                      <Icon name="attach" />
                    </button>
                  </Tip>
                  <Tip label={tr('inbox.poll')}>
                    <button
                      type="button"
                      aria-label={tr('inbox.poll')}
                      aria-haspopup="dialog"
                      disabled={!mayAttach}
                      onClick={() => setPolling(true)}
                    >
                      <Icon name="poll" />
                    </button>
                  </Tip>
                  <Tip label={tr('inbox.quickRepliesTypeInTheMessage')}>
                    <button
                      type="button"
                      aria-label={tr('inbox.quickReplies')}
                      aria-expanded={picker}
                      disabled={boxDisabled}
                      onClick={() => {
                        if (picker) {
                          setPicker(false);
                          focusBox();
                          return;
                        }
                        void quick.load();
                        setPicker(true);
                      }}
                    >
                      <Icon name="bolt" />
                    </button>
                  </Tip>
                </>
              )}
              {recorder !== 'idle' ? (
                <span className="recording" role="status">
                  <span className="dot" aria-hidden="true" />{' '}
                  {recorder === 'starting'
                    ? tr('inbox.openingTheMicrophone')
                    : tr('inbox.recordingFloorPadstart', {
                        floor: Math.floor(seconds / 60),
                        padStart: String(seconds % 60).padStart(2, '0'),
                      })}
                  <Tip label={tr('inbox.cancelRecording')} shortcut="cancel-recording">
                    <button
                      type="button"
                      aria-keyshortcuts={ariaKeys('cancel-recording')}
                      onClick={() => voice.current?.finish(false)}
                    >
                      {tr('common.cancel')}
                    </button>
                  </Tip>
                </span>
              ) : (
                <Tip label={tr('inbox.internalNoteOnlyTheTeamSees')}>
                  <button
                    type="button"
                    className="note-toggle"
                    aria-pressed={noteMode}
                    onClick={() => {
                      setNoteMode(!noteMode);
                      focusBox();
                    }}
                  >
                    <Icon name="note" size={16} />

                    {tr('inbox.internalNote')}
                  </button>
                </Tip>
              )}
              <span className="spacer" />
              <Tip label={tr('inbox.keyboardShortcuts')} shortcut="help">
                <button
                  type="button"
                  className="keys-button"
                  aria-label={tr('inbox.keyboardShortcuts')}
                  aria-keyshortcuts={ariaKeys('help')}
                  aria-haspopup="dialog"
                  onClick={onShowShortcuts}
                >
                  <Icon name="keyboard" />
                </button>
              </Tip>
              <Tip label={primaryTip(tr)[action].label} shortcut={primaryTip(tr)[action].shortcut}>
                <button
                  ref={primaryButton}
                  type="button"
                  className={`primary${action === 'record' ? ' mic' : ''}`}
                  disabled={primaryDisabled}
                  aria-label={action === 'record' ? tr('inbox.recordAudio') : undefined}
                  aria-keyshortcuts={ariaKeys(primaryTip(tr)[action].shortcut)}
                  onClick={primary}
                >
                  {action !== 'record' && (
                    <span className={action === 'send' ? 'send-label' : undefined}>
                      {composerLabels(tr)[action]}
                    </span>
                  )}
                  <Icon
                    name={action === 'note' ? 'lock' : action === 'record' ? 'mic' : 'send'}
                    size={16}
                  />
                </button>
              </Tip>
            </div>
          </div>
          {polling && (
            <PollDialog
              conversationId={id}
              ids={pollIds.current}
              onClose={() => setPolling(false)}
              onSent={() => {
                // closed first: the dialog hands focus to its button, then the box takes it
                flushSync(() => setPolling(false));
                toLatest();
                focusBox('if-allowed');
                onChanged();
                void refresh();
              }}
            />
          )}
          {askBot && detail.bot && (
            <ResolveBotDialog
              off={detail.bot.off}
              onAnswer={(bot, remember) => void answerBot(bot, remember)}
              onCancel={() => setAskBot(false)}
            />
          )}
        </div>
        {panel && detail.contact && (
          <ChatPanel
            tab={panel}
            onTab={showPanel}
            onClose={closePanel}
            docked={docked}
            focusFirst={panelAsked && !docked}
            contact={
              <ContactTab
                contactId={detail.contact.id}
                namesWorkspace={severalWorkspaces(me)}
                conversationId={detail.id}
                {...(detail.bot
                  ? {
                      conversationBot: {
                        bot: detail.bot,
                        ownerType: detail.owner.type,
                        onChanged: () => void refresh(),
                      },
                    }
                  : {})}
              />
            }
            sales={
              <SalesTab
                drafts={dealDrafts}
                conversationId={detail.id}
                contact={detail.contact}
                workspaceId={detail.workspace.id}
                userId={me.user.id}
                closed={closedSales}
              />
            }
          />
        )}
      </div>
      {transferring && (
        <Modal
          label={tr('inbox.transferConversation')}
          title={tr('inbox.transferConversation')}
          onClose={() => setTransferring(null)}
          footer={
            <button type="button" onClick={() => setTransferring(null)}>
              {tr('common.cancel')}
            </button>
          }
        >
          {transferring.departments.length > 0 && (
            <div className="choice-list">
              <h3>{tr('common.department')}</h3>
              {transferring.departments.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => {
                    setTransferring(null);
                    void act('department', { departmentId: q.id });
                  }}
                >
                  <Icon name="team" />
                  <span>
                    {q.name}
                    {botMayAnswer(q.id) && departmentBotText(tr, q.bot) && (
                      <small>{departmentBotText(tr, q.bot)}</small>
                    )}
                  </span>
                </button>
              ))}
            </div>
          )}
          {can?.transfer && (
            <div className="choice-list">
              <h3>{tr('inbox.person')}</h3>
              {others.length === 0 && <p className="muted">{tr('inbox.nobodyElse')}</p>}
              {others.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => {
                    setTransferring(null);
                    void act('transfer', { userId: u.id });
                  }}
                >
                  <Avatar name={u.name} />
                  <span>{u.name}</span>
                </button>
              ))}
            </div>
          )}
        </Modal>
      )}
    </section>
  );
}

/** The line that opens a day in a conversation (95-ux-review criterion 3). */
export function DayLine({ at, before }: { at: string; before: string | undefined }) {
  const tr = useT();
  if (!startsDay(at, before)) return null;
  return (
    <div className="day-line">
      <span>{dayLabel(tr, at)}</span>
    </div>
  );
}

export function Bubble({
  m,
  found = false,
  onReply,
  showSender = false,
  onDownload,
  onTranscribe,
}: {
  m: TimelineItem;
  /** The one the search opened: it stands out for a moment. */
  found?: boolean;
  onReply?: (() => void) | undefined;
  /** 24-wa-groups criterion 6: the sender's name above the first of their bubbles in a row. */
  showSender?: boolean;
  onDownload?: (() => void) | undefined;
  /** 27-audio-transcription criterion 23: "Transcribe" / "Try again"; resolves to an error text or null. */
  onTranscribe?: (() => Promise<string | null>) | undefined;
}) {
  const tr = useT();
  if (m.kind === 'event')
    return (
      <div className="event" data-message={m.id}>
        {eventText(tr, m.event)}
      </div>
    );
  const aiNote = m.kind === 'note' && m.author.type === 'bot' && !!m.author.flow;
  const cls =
    m.kind === 'note'
      ? aiNote
        ? 'bubble note ai'
        : 'bubble note'
      : m.direction === 'out'
        ? 'bubble out'
        : 'bubble';
  const label = kindLabel(tr, m);
  return (
    <div
      data-message={m.id}
      className={`${cls}${m.callsBusiness ? ' calls-business' : ''}${
        m.status === 'failed' && m.failureReason === REEVALUATED ? ' reevaluated' : ''
      }${found ? ' found' : ''}`}
    >
      {showSender && m.sender && <div className="sender">{m.sender.name}</div>}
      {m.kind === 'note' && (
        <div className="label">
          {tr('inbox.internalNote2')}{' '}
          {aiNote
            ? tr('inbox.authorFlowFlow', {
                author: m.author.name ?? tr('common.bot'),
                flow: m.author.flow,
              })
            : m.author.type === 'bot'
              ? tr('common.bot')
              : m.author.name}
        </div>
      )}
      {m.direction === 'out' && m.author.type === 'bot' && (
        <div className="label">
          {m.author.name ? tr('inbox.botAuthor', { author: m.author.name }) : tr('common.bot')}
        </div>
      )}
      {m.direction === 'out' && m.storeBy && (
        <div className="label">{tr('storeMessages.sentByStore', { name: m.storeBy })}</div>
      )}
      {m.direction === 'out' && m.author.type === 'phone' && (
        <div className="label">
          {tr(m.automatic ? 'inbox.automaticReply' : 'inbox.sentFromThePhone')}
        </div>
      )}
      {m.direction === 'out' && m.author.type === 'user' && m.author.name && (
        <div className="label">
          {m.author.name}
          {m.signed && tr('inbox.signed')}
        </div>
      )}
      {m.forwarded && !m.deletedAt && m.kind !== 'note' && m.kind !== 'event' && (
        <div className="forwarded">
          <Icon name={m.forwarded.many ? 'forwardMany' : 'forward'} size={14} />
          {m.forwarded.many ? tr('inbox.forwardedManyTimes') : tr('inbox.forwarded')}
        </div>
      )}
      {m.quoted && <div className="quote">{m.quoted.text ?? tr('inbox.deletedMessage')}</div>}
      {m.deletedAt ? (
        <span className="deleted">{tr('inbox.deletedMessage')}</span>
      ) : (
        <>
          {label && !(m.media?.status === 'stored' && m.media.url && m.kind !== 'audio') && (
            <div className="label">{label}</div>
          )}
          {m.media && <MediaContent m={m} onDownload={onDownload} />}
          {m.kind === 'audio' && (m.transcript || m.canTranscribe) && (
            <Transcript m={m} onTranscribe={onTranscribe} />
          )}
          {m.kind === 'location' && m.location && (
            <a
              href={`https://www.google.com/maps?q=${m.location.latitude},${m.location.longitude}`}
              target="_blank"
              rel="noreferrer"
            >
              {m.location.latitude.toFixed(5)}, {m.location.longitude.toFixed(5)}
            </a>
          )}
          {m.text && !replacesText(m.special) && <MentionText text={m.text} m={m} />}
          {m.special && <SpecialCard s={m.special} />}
          {m.caption && !replacesText(m.special) && <MentionText text={m.caption} m={m} />}
        </>
      )}
      {m.reactions.length > 0 && (
        <div className="reactions">
          {m.reactions.map((r) => `${r.emoji}${r.count > 1 ? ` ${r.count}` : ''}`).join('  ')}
        </div>
      )}
      <div className="foot">
        {m.editedAt && !m.deletedAt && <span>{tr('inbox.edited')}</span>}
        <time dateTime={m.createdAt}>{timeText(tr, m.createdAt)}</time>
        {m.botSay && m.status === 'pending' && <BotSayLine say={m.botSay} />}
        {m.status && m.direction === 'out' && !(m.botSay && m.status === 'pending') && (
          <span className={m.status === 'failed' ? 'failed' : undefined}>
            {m.status === 'failed' && m.failureReason && BOT_STOPPED_REASONS.has(m.failureReason)
              ? botStoppedText(tr, m.failureReason)
              : deliveryLabels(tr)[m.status]}
            {m.status === 'failed' && m.failureReason && !BOT_STOPPED_REASONS.has(m.failureReason)
              ? ` (${m.failureReason})`
              : ''}
          </span>
        )}
        {onReply && m.kind !== 'note' && !m.deletedAt && (
          <Tip label={tr('inbox.reply')}>
            <button type="button" className="link" aria-label={tr('inbox.reply')} onClick={onReply}>
              <Icon name="reply" size={15} />
            </button>
          </Tip>
        )}
      </div>
    </div>
  );
}

/**
 * "Bot waiting · answers in m:ss" / "Bot typing…" under a planned bot message
 * (43-bot-typing criterion 14), ticking each second; once due, the usual pending label.
 */
function BotSayLine({ say }: { say: { typingAt: string; dueAt: string } }) {
  const tr = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const label = botSayLabel(tr, say, now);
  return <span className="bot-say">{label ?? deliveryLabels(tr).pending}</span>;
}

/** Lines of a transcript shown before "See more" (criterion 5). */
const TRANSCRIPT_LINES = 6;

/** The transcript under an audio (27-audio-transcription criteria 5, 16, 23, 24). */
function Transcript({
  m,
  onTranscribe,
}: {
  m: TimelineItem;
  onTranscribe?: (() => Promise<string | null>) | undefined;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // "See more" whenever the clamp hides text, at any width (review finding 1)
  const [cut, setCut] = useState(false);
  const textRef = useRef<HTMLDivElement>(null);
  const t = m.transcript;
  const shown = t?.status === 'done' ? (t.text ?? '') : '';
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || open || !shown) {
      setCut(false);
      return;
    }
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, shown]);
  const button =
    m.canTranscribe && onTranscribe ? (
      <button
        type="button"
        className="link"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          // "Transcribing…" comes from the timeline after the 202, never before (criterion 24)
          const err = await onTranscribe();
          setBusy(false);
          setError(err);
        }}
      >
        {t ? tr('common.tryAgain') : tr('inbox.transcribe')}
      </button>
    ) : null;
  return (
    <div className="transcript" data-status={t?.status ?? 'none'}>
      {t?.status === 'pending' && <span className="muted">{tr('inbox.transcribing')}</span>}
      {t?.status === 'done' && (
        <>
          <div
            ref={textRef}
            className={open ? 'text' : 'text clamp'}
            style={open ? undefined : { WebkitLineClamp: TRANSCRIPT_LINES }}
          >
            {t.text}
          </div>
          {!open && cut && (
            <button type="button" className="link" onClick={() => setOpen(true)}>
              {tr('inbox.seeMore')}
            </button>
          )}
        </>
      )}
      {t?.status === 'failed' && (
        <span className="muted">
          {tr('inbox.couldntTranscribeTranscriptreason', {
            transcriptReason: transcriptReasonText(tr, t.reason),
          })}
        </span>
      )}
      {button}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

/** A text with each mention of a group shown as a chip (24-wa-groups criterion 16). */
function MentionText({ text, m }: { text: string; m: TimelineItem }) {
  if (!m.mentions.length) return <div>{text}</div>;
  return (
    <div>
      {mentionSegments(text, m.mentions).map((seg, i) =>
        seg.kind === 'mention' ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments of one immutable text
          <span key={i} className="mention">
            {seg.text}
          </span>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments of one immutable text
          <span key={i}>{seg.text}</span>
        ),
      )}
    </div>
  );
}

/** A received or sent file in the timeline (criteria 7, 8, 14, 25). */
function MediaContent({
  m,
  onDownload,
}: {
  m: TimelineItem;
  onDownload?: (() => void) | undefined;
}) {
  const tr = useT();
  const media = m.media;
  if (!media) return null;
  // A file WhatsApp may still have (24-wa-groups criteria 29, 38; 59-inbox-media-v2 criterion 4).
  const ask = onDownload ? mediaFetchText(tr, media) : null;
  if (ask) {
    return (
      <div className="doc">
        <span className="name">
          <Icon name="file" /> {media.fileName ?? kindLabel(tr, m) ?? tr('inbox.file')}
        </span>
        {media.size !== undefined && <span className="size">{fileSize(tr, media.size)}</span>}
        {ask.hint && <span className="muted">{ask.hint}</span>}
        <button type="button" className="link" onClick={onDownload}>
          {ask.button}
        </button>
      </div>
    );
  }
  const state = mediaStateText(tr, media);
  if (state || !media.url)
    return <div className="media-state">{state ?? tr('inbox.mediaUnavailableSeeItOnThe')}</div>;
  const url = media.url;
  switch (m.kind) {
    case 'image':
    case 'sticker':
      return (
        <a href={url} target="_blank" rel="noreferrer">
          {/* biome-ignore lint/performance/noImgElement: a private, authenticated file, never optimised */}
          <img
            className={m.kind === 'sticker' ? 'media sticker' : 'media'}
            src={url}
            alt={m.caption ?? (m.kind === 'sticker' ? tr('inbox.sticker') : tr('inbox.image'))}
            loading="lazy"
          />
        </a>
      );
    case 'audio':
      return (
        // biome-ignore lint/a11y/useMediaCaption: a customer's voice note has no captions
        <audio className="media" controls preload="metadata">
          <source src={url} type={media.mimetype} />
          {/* browsers without Ogg/Opus (Safari) play this one (criterion 25) */}
          <source src={`${url}?as=mp4`} type="audio/mp4" />
        </audio>
      );
    case 'video':
      // biome-ignore lint/a11y/useMediaCaption: a customer's video has no captions
      return <video className="media" controls preload="metadata" src={url} />;
    default:
      return (
        <div className="doc">
          <span className="name">
            <Icon name="file" /> {media.fileName ?? tr('common.document')}
          </span>
          {media.size !== undefined && <span className="size">{fileSize(tr, media.size)}</span>}
          <a href={url} download={media.fileName ?? true}>
            {tr('inbox.download')}
          </a>
        </div>
      );
  }
}

/** "Let the bot answer when the customer comes back?" (12-bot-resolve criteria 1, 5, 5a, 9). */
function ResolveBotDialog({
  off,
  onAnswer,
  onCancel,
}: {
  off: boolean;
  onAnswer: (bot: boolean, remember: boolean) => void;
  onCancel: () => void;
}) {
  const tr = useT();
  const [remember, setRemember] = useState(false);
  return (
    <Modal
      label={tr('inbox.resolveConversation')}
      title={tr('inbox.resolveConversation')}
      onClose={onCancel}
      footer={
        <>
          <button type="button" onClick={() => onAnswer(false, remember)}>
            {tr('common.no')}
          </button>
          <button type="button" className="primary" onClick={() => onAnswer(true, remember)}>
            {tr('common.yes')}
          </button>
        </>
      }
    >
      <p>{tr('inbox.letTheBotAnswerWhenThe')}</p>
      {off && <p className="muted">{tr('inbox.theBotIsOffInThis')}</p>}
      <Switch
        label={tr('inbox.rememberMyChoice')}
        description={tr('inbox.changeItLaterInMyProfile')}
        checked={remember}
        onChange={setRemember}
      />
    </Modal>
  );
}

/** The top of the timeline once no stored page is left (26-history-sync criterion 22). */
function HistoryTop({ state, onRequest }: { state: HistoryView['state']; onRequest: () => void }) {
  const tr = useT();
  if (state === 'requested')
    return (
      <p className="history-top" role="status">
        {tr('inbox.syncing')}
      </p>
    );
  if (state === 'exhausted')
    return <p className="history-top muted">{tr('inbox.thereAreNoOlderMessagesOn')}</p>;
  if (state === 'failed')
    return (
      <div className="history-top">
        <p className="muted">{tr('inbox.thePhoneDidntAnswerKeepWhatsapp')}</p>
        <button type="button" onClick={onRequest}>
          {tr('common.tryAgain')}
        </button>
      </div>
    );
  return (
    <div className="history-top">
      <button type="button" onClick={onRequest}>
        {tr('inbox.fetchEarlierMessages')}
      </button>
    </div>
  );
}
