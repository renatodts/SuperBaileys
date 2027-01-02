import type { Currency } from './i18n/currency';
import type { Locale } from './i18n/locale';
import type { Mode } from './mode';
import type { Special } from './special';

export interface Me {
  user: { id: string; name: string; email: string };
  workspaces: { id: string; name: string; role: 'admin' | 'agent'; isDefault?: boolean }[];
  isSuperAdmin: boolean;
  /**
   * Only for a super-admin on a workspace's domain, where the platform does not open (AD-144): the
   * address where it does, or null while it is not known.
   */
  platform?: { address: string | null };
  /** Admin of at least one workspace (05-accounts criterion 7). */
  canManageTeam: boolean;
  /** "Mark as read" (07-read-receipts criterion 2). */
  preferences?: {
    markReadOnWhatsApp: boolean;
    botOnResolve?: BotOnResolve;
    /** 57-inbox-replies criterion 10; a null signature is the person's name */
    signMessages?: boolean;
    signature?: string | null;
    /** 58-inbox-queues criterion 18 */
    receiving?: boolean;
    /** 65-i18n-web criterion 3; null follows the browser. */
    locale?: Locale | null;
    /** 95-ux-review criterion 13; absent from an older api, and then nothing of it is shown. */
    onboarding?: { tour?: string; steps?: string; star?: string };
  };
  /** The operation mode of the installation (91-operation-mode); read it with `modeOf`. */
  mode?: Mode;
  /** What every amount is in (AD-121); the api of the version before says none. */
  currency?: Currency;
}

/** "When resolving" (12-bot-resolve criterion 5). */
export type BotOnResolve = 'ask' | 'on' | 'off';

/** The bot in one conversation (12-bot-resolve criteria 1, 12a). */
export interface ConversationBot {
  available: boolean;
  off: boolean;
  agentName: string | null;
  contactDisabled: boolean;
}

export type ConversationStatus = 'waiting' | 'open' | 'resolved';

/** A conversation's older-history request (26-history-sync criterion 22). */
export interface HistoryView {
  state: 'idle' | 'requested' | 'failed' | 'exhausted';
  at: string | null;
}

export interface ConversationItem {
  id: string;
  workspace: { id: string; name: string };
  number: { id: string; label: string };
  /** Null for a group conversation (24-wa-groups). */
  contact: {
    id: string;
    name: string | null;
    phone: string | null;
    /** Version of the WhatsApp photo (61-crm-tools criterion 13). */
    /** The name a text to the customer may say: never the one saved on the business's phone. */
    customerName?: string | null;
    photo?: string | null;
  } | null;
  group: {
    id: string;
    subject: string | null;
    size: number | null;
    leftAt: string | null;
    announce: boolean;
    selfAdmin: boolean;
  } | null;
  status: ConversationStatus;
  owner: { type: 'none' | 'user' | 'bot'; id: string | null; name: string | null };
  lastMessageAt: string;
  preview: string | null;
  unreadCount: number;
  /** 58-inbox-queues criterion 7 */
  department?: { id: string; name: string } | null;
}

/** What the search of the inbox finds (125-inbox-search), besides conversations. */
export interface FoundContact {
  id: string;
  workspace: { id: string; name: string };
  name: string | null;
  phone: string | null;
  photo: string | null;
}

export interface FoundMessage {
  conversation: ConversationItem;
  message: {
    id: string;
    createdAt: string;
    /** `person` with no name is the customer of a one-to-one conversation. */
    author: {
      type: 'note' | 'user' | 'bot' | 'phone' | 'person';
      id: string | null;
      name: string | null;
    };
    excerpt: { text: string; hit: boolean }[];
  };
}

export interface CanAct {
  take: boolean;
  reply: boolean;
  transfer: boolean;
  release: boolean;
  resolve: boolean;
  /** Move to a department (58-inbox-queues criterion 5) */
  department?: boolean;
}

export interface TimelineItem {
  id: string;
  direction: 'in' | 'out' | 'internal';
  /** `flow`: the flow of an AI agent's note (34-ai-extra-tools criterion 5). */
  author: { type: string; id: string | null; name: string | null; flow?: string | null };
  kind: string;
  text: string | null;
  caption: string | null;
  media: {
    status: 'pending' | 'stored' | 'failed' | 'too_large' | 'unavailable' | 'on_demand';
    mimetype?: string;
    fileName?: string;
    seconds?: number;
    size?: number;
    url?: string;
    /** The file can be asked for: "Download" or "Try again" (59-inbox-media-v2). */
    canFetch?: boolean;
  } | null;
  /** The id a message sent from the panel was posted with; null for the others. */
  clientMessageId?: string | null;
  /** 27-audio-transcription: the audio's transcript, null when none */
  transcript: { status: 'pending' | 'done' | 'failed'; text?: string; reason?: string } | null;
  canTranscribe: boolean;
  /** 43-bot-typing: a planned bot message's typing and send times, while planned */
  botSay?: { typingAt: string; dueAt: string } | null;
  location: { latitude: number; longitude: number } | null;
  /** 62-special-messages */
  special?: Special | null;
  quoted: { id: string; text: string | null } | null;
  /** 14-forwarded */
  forwarded: { many: boolean } | null;
  status: 'pending' | 'sent' | 'delivered' | 'read' | 'failed' | null;
  failureReason: string | null;
  editedAt: string | null;
  deletedAt: string | null;
  reactions: { emoji: string; count: number }[];
  event: {
    event?: string;
    actorName?: string;
    targetName?: string;
    /** 58-inbox-queues `department`, `assign` and `unattended`; 74-flow-queue-step `bot_end`; 75-queue-bot `bot_start` */
    departmentName?: string;
    departmentGone?: boolean;
    /** 75-queue-bot: department bots answered this customer too often to come again now. */
    departmentBotLimit?: boolean;
    /** 11-bot `bot_start` / `bot_end` */
    agentName?: string;
    reason?: string;
    /** 16-ai-step `bot_route` / `bot_bridge` */
    aiAgentName?: string;
    route?: string;
    to?: string;
    /** 18-ai-tools `bot_tools`: labels of the tools used */
    tools?: string[];
    /** 51-http-integrations `bot_http` */
    site?: string;
    /** 51-http-integrations `bot_webhook`: the webhook's name */
    webhook?: string;
    status?: number;
    error?: string;
    /** 57-flow-deal-step `bot_deal`: a deal created, or why not */
    title?: string;
    stage?: string;
    pipeline?: string;
    valueCents?: number;
    /** 87-bot-deal-fields: what it was born with; fields by name */
    owner?: string;
    closeOn?: string;
    fields?: string[];
    skipped?: string;
    notes?: string[];
  } | null;
  /** 24-wa-groups: author of an incoming group message */
  sender: { jid: string; name: string } | null;
  mentions: { jid: string; user: string; name: string }[];
  callsBusiness: boolean;
  /** 57-inbox-replies criterion 14 */
  signed?: boolean;
  /** 67-automatic-replies: a greeting or away message of the WhatsApp Business app. */
  automatic?: boolean;
  /** 78-store-messages: who asked for it in the store's panel */
  storeBy?: string | null;
  createdAt: string;
}

/** 24-wa-groups criterion 13 */
/** The bot of a group (25-group-bots criterion 31). */
export interface GroupBotSettings {
  agentId: string | null;
  agentName: string | null;
  keywords: string[];
  participantMode: 'all' | 'only' | 'except';
  participants: string[];
}

export interface GroupPanel {
  workspaceId: string;
  subject: string | null;
  description: string | null;
  size: number | null;
  announce: boolean;
  selfAdmin: boolean;
  leftAt: string | null;
  participants: {
    jid: string;
    name: string;
    phone: string | null;
    admin: 'member' | 'admin' | 'superadmin';
    contactId: string | null;
  }[];
  bot: GroupBotSettings;
  canManageBot: boolean;
}

export interface NumberItem {
  id: string;
  workspace: { id: string; name: string };
  label: string;
  phone: string | null;
  status: string;
  statusReason: string | null;
  desiredState: string;
  lastSeenAt: string | null;
  problem: boolean;
  canManage: boolean;
  /** Where its new conversations wait (58-inbox-queues criterion 3) */
  departmentId?: string | null;
  /** The flow agent answering on it (11-bot criterion 6). */
  botAgent?: { id: string; name: string; active: boolean } | null;
}

export type InboxView = 'mine' | 'waiting' | 'all' | 'resolved' | 'groups';
