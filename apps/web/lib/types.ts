export interface Me {
  user: { id: string; name: string; email: string };
  agencies: { id: string; name: string }[];
  activeAgencyId: string | null;
  companies: { id: string; name: string; role: 'admin' | 'agent' }[];
  isMaster: boolean;
  isSuperAdmin: boolean;
  /** Master, or admin of at least one company (05-accounts criterion 7). */
  canManageTeam: boolean;
  /** "Marcar como lida" (07-read-receipts criterion 2). */
  preferences?: { markReadOnWhatsApp: boolean; botOnResolve?: BotOnResolve };
}

/** "Ao resolver" (12-bot-resolve criterion 5). */
export type BotOnResolve = 'ask' | 'on' | 'off';

/** The bot in one conversation (12-bot-resolve criteria 1, 12a). */
export interface ConversationBot {
  available: boolean;
  off: boolean;
  agentName: string | null;
  contactDisabled: boolean;
}

export type ConversationStatus = 'waiting' | 'open' | 'resolved';

export interface ConversationItem {
  id: string;
  company: { id: string; name: string };
  number: { id: string; label: string };
  contact: { id: string; name: string | null; phone: string | null };
  status: ConversationStatus;
  owner: { type: 'none' | 'user' | 'bot'; id: string | null; name: string | null };
  lastMessageAt: string;
  preview: string | null;
  unreadCount: number;
}

export interface CanAct {
  take: boolean;
  reply: boolean;
  transfer: boolean;
  release: boolean;
  resolve: boolean;
}

export interface TimelineItem {
  id: string;
  direction: 'in' | 'out' | 'internal';
  author: { type: string; id: string | null; name: string | null };
  kind: string;
  text: string | null;
  caption: string | null;
  media: {
    status: 'pending' | 'stored' | 'failed' | 'too_large' | 'unavailable';
    mimetype?: string;
    fileName?: string;
    seconds?: number;
    size?: number;
    url?: string;
  } | null;
  location: { latitude: number; longitude: number } | null;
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
    /** 11-bot `bot_start` / `bot_end` */
    agentName?: string;
    reason?: string;
    /** 16-ai-step `bot_route` / `bot_bridge` */
    aiAgentName?: string;
    route?: string;
    to?: string;
    /** 18-ai-tools `bot_tools`: labels of the tools used */
    tools?: string[];
  } | null;
  createdAt: string;
}

export interface NumberItem {
  id: string;
  company: { id: string; name: string };
  label: string;
  phone: string | null;
  status: string;
  statusReason: string | null;
  desiredState: string;
  lastSeenAt: string | null;
  problem: boolean;
  canManage: boolean;
  /** The flow agent answering on it (11-bot criterion 6). */
  botAgent?: { id: string; name: string } | null;
}

export type InboxView = 'mine' | 'waiting' | 'all' | 'resolved';
