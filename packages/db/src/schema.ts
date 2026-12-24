import { currentToolId, storedToolId } from '@superbaileys/bot-engine';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// Tenant isolation (AD-003): every table under `agencies` carries `agency_id` and has forced
// row level security; company-scoped tables also carry `company_id`. Policies live in the
// hand-written migration `0001_rls.sql`; the rls-coverage test fails if a new table lacks them.

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

/**
 * The id of an AI tool: rows keep the ids of the version before, which its worker reads, and the code
 * sees the ids of now whichever a row has (AD-115). Any other text goes through as it is.
 */
const toolId = customType<{ data: string; driverData: string }>({
  dataType: () => 'text',
  toDriver: storedToolId,
  fromDriver: currentToolId,
});

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

export const agencyStatus = pgEnum('agency_status', ['active', 'blocked']);
export const agencyRole = pgEnum('agency_role', ['master']);
export const companyRole = pgEnum('company_role', ['admin', 'agent']);
export const companyStatus = pgEnum('company_status', ['active', 'archived']);

export const agencies = pgTable(
  'agencies',
  {
    id: id(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    status: agencyStatus('status').notNull().default('active'),
    limits: jsonb('limits').notNull().default(sql`'{}'::jsonb`),
    branding: jsonb('branding').notNull().default(sql`'{}'::jsonb`),
    /**
     * The agency's own host (06-white-label door 1): lower-case, set by the super-admin or by a
     * verified claim of a master (AD-067).
     */
    domain: text('domain'),
    /** A domain being set up and the last check of the live one (52-agency-domains door 1). */
    domainSetup: jsonb('domain_setup'),
    /** The installation's own agency (45-default-org door 1): at most one, made by `/setup`. */
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('agencies_slug_key').on(t.slug),
    uniqueIndex('agencies_domain_key').on(sql`lower(${t.domain})`),
    uniqueIndex('agencies_default_key').on(sql`(true)`).where(sql`${t.isDefault}`),
  ],
);

/** Instance-level: a user may belong to several agencies/companies. No RLS. */
export const users = pgTable(
  'users',
  {
    id: id(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    isSuperAdmin: boolean('is_super_admin').notNull().default(false),
    /** "Mark as read" (07-read-receipts, AD-027): per person, off by default. */
    markReadOnWhatsapp: boolean('mark_read_on_whatsapp').notNull().default(false),
    /** What "Resolve" does about the bot (12-bot-resolve criterion 5): ask, on or off. */
    botOnResolve: text('bot_on_resolve', { enum: ['ask', 'on', 'off'] })
      .notNull()
      .default('ask'),
    /** Sign the texts this person sends (57-inbox-replies door 2); null signature = their name. */
    signMessages: boolean('sign_messages').notNull().default(false),
    signature: text('signature'),
    /** "Receive conversations" (58-inbox-queues criterion 18): off, round-robin gives them nothing. */
    receiving: boolean('receiving').notNull().default(true),
    /** The panel's language (65-i18n-web door 1, AD-084); null follows the browser. */
    locale: text('locale', { enum: ['en', 'pt-BR'] }),
    /** What of the panel's welcome this person already ended (95-ux-review door 1): `onboarding.ts`. */
    onboarding: jsonb('onboarding')
      .$type<{ tour?: string; steps?: string }>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('users_email_key').on(sql`lower(${t.email})`)],
);

export const agencyMembers = pgTable(
  'agency_members',
  {
    id: id(),
    agencyId: uuid('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: agencyRole('role').notNull().default('master'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('agency_members_agency_user_key').on(t.agencyId, t.userId)],
);

export const companies = pgTable(
  'companies',
  {
    id: id(),
    agencyId: uuid('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    status: companyStatus('status').notNull().default('active'),
    timezone: text('timezone').notNull().default('America/Sao_Paulo'),
    businessHours: jsonb('business_hours').notNull().default(sql`'{}'::jsonb`),
    /** "AI autofill" (34-ai-extra-tools criterion 9, AD-051). */
    aiAutofill: boolean('ai_autofill').notNull().default(true),
    /** The agency's first company (45-default-org door 1): at most one per agency. */
    isDefault: boolean('is_default').notNull().default(false),
    /** The company's own brand and host (80-company-brand door 1), the same shapes as the agency's. */
    branding: jsonb('branding').notNull().default(sql`'{}'::jsonb`),
    domain: text('domain'),
    domainSetup: jsonb('domain_setup'),
    /** The most numbers and users it may have, set by the super-admin (118-workspaces-only); none: no limit. */
    limits: jsonb('limits').notNull().default(sql`'{}'::jsonb`),
    /** Who answers for the data, and by which law (93-privacy door 6): `privacy-requests.ts`. */
    privacy: jsonb('privacy').notNull().default(sql`'{}'::jsonb`),
    /** Messages, files and idle contacts older than this many months go; null keeps them (93-privacy S6). */
    retentionMonths: integer('retention_months'),
    /** Nothing is deleted before this: a day to change one's mind. */
    retentionFrom: timestamp('retention_from', { withTimezone: true }),
    /** When the last sweep left nothing to delete. */
    retentionDoneAt: timestamp('retention_done_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('companies_agency_idx').on(t.agencyId),
    uniqueIndex('companies_default_key').on(t.agencyId).where(sql`${t.isDefault}`),
    uniqueIndex('companies_domain_key').on(sql`lower(${t.domain})`),
  ],
);

export const companyMembers = pgTable(
  'company_members',
  {
    id: id(),
    agencyId: uuid('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'cascade' }),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: companyRole('role').notNull().default('agent'),
    /**
     * What a master of v0.1.0 was in the company before that made them its admin: `none`, `agent`, or null
     * when it did not. Only triggers read it (118-workspaces-only).
     */
    beforeMaster: text('before_master'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('company_members_company_user_key').on(t.companyId, t.userId),
    index('company_members_user_idx').on(t.userId),
  ],
);

// WhatsApp numbers and their Baileys credentials (02-baileys-gateway, AD-009, AD-010).
// Company-scoped RLS lives in the hand-written migration `0003_wa_rls.sql`.

export const waDesiredState = pgEnum('wa_desired_state', ['running', 'stopped', 'logout']);
export const waNumberStatus = pgEnum('wa_number_status', [
  'idle',
  'qr',
  'pairing_code',
  'connecting',
  'connected',
  'reconnecting',
  'disconnected',
  'logged_out',
  'forbidden',
  'qr_expired',
]);

export const waNumbers = pgTable(
  'wa_numbers',
  {
    id: id(),
    agencyId: uuid('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'cascade' }),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    /** Digits only, set when the number first connects. Not unique: a number can be relinked. */
    phone: text('phone'),
    desiredState: waDesiredState('desired_state').notNull().default('stopped'),
    /** Incremented by every operator command; a gateway only stops a number at the version it saw. */
    desiredVersion: integer('desired_version').notNull().default(0),
    status: waNumberStatus('status').notNull().default('idle'),
    statusReason: text('status_reason'),
    /** Token of the session whose status events the worker applies (AD-009). */
    sessionToken: text('session_token'),
    ownerGateway: text('owner_gateway'),
    lastStatusAt: timestamp('last_status_at', { withTimezone: true }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
    /** The flow agent answering on this number (11-bot door 1); composite FK in 0015_bot_rls. */
    botAgentId: uuid('bot_agent_id'),
    /** When the number was linked to its agent: older messages never start the bot (criterion 17). */
    botLinkedAt: timestamp('bot_linked_at', { withTimezone: true }),
    /** Messages and conversations WhatsApp history brought so far (28-history-progress door 1). */
    historyMessages: integer('history_messages').notNull().default(0),
    historyConversations: integer('history_conversations').notNull().default(0),
    /** When the last history batch stored something on this number. */
    historyLastAt: timestamp('history_last_at', { withTimezone: true }),
    /**
     * Show when the customer is typing (57-inbox-replies door 3): keeps the number online while a
     * conversation is open, which can silence the business phone, so an admin switches it on.
     */
    showTyping: boolean('show_typing').notNull().default(false),
    /** Where its new conversations wait (58-inbox-queues door 1); composite FK in the migration. */
    queueId: uuid('queue_id'),
    /** When the phone's address book was read for contacts already stored (68-contact-names door 2). */
    contactsReadAt: timestamp('contacts_read_at', { withTimezone: true }),
    /** When the number was last unlinked: names WhatsApp sent before it are not stored any more. */
    namesForgottenAt: timestamp('names_forgotten_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('wa_numbers_company_idx').on(t.companyId),
    uniqueIndex('wa_numbers_id_tenant_key').on(t.id, t.agencyId, t.companyId),
  ],
);

/**
 * Names WhatsApp gave a number for people who may not be contacts yet (68-contact-names door 1,
 * AD-087): the phone's address book and the names people chose. Read only to name a contact; no
 * route returns it, and it goes with the number's link.
 */
export const waContactNames = pgTable(
  'wa_contact_names',
  {
    numberId: uuid('number_id').notNull(),
    /** `<digits>@s.whatsapp.net` or `<n>@lid`. */
    waId: text('wa_id').notNull(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    /** The same person's id in the other form. */
    altId: text('alt_id'),
    savedName: text('saved_name'),
    pushName: text('push_name'),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ columns: [t.numberId, t.waId] }),
    index('wa_contact_names_company_wa_id_idx').on(t.companyId, t.waId),
    index('wa_contact_names_company_alt_id_idx').on(t.companyId, t.altId),
  ],
);

export const waAuthKeys = pgTable(
  'wa_auth_keys',
  {
    numberId: uuid('number_id').notNull(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    /** `creds` for the creds record, otherwise the Baileys key type. */
    type: text('type').notNull(),
    keyId: text('key_id').notNull(),
    /** Version byte, iv, tag, ciphertext (AD-010). Never plaintext. */
    value: bytea('value').notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.numberId, t.type, t.keyId] })],
);

// Shared inbox (03-inbox, AD-015, AD-017, AD-018). Company-scoped RLS lives in the hand-written
// migration `0005_inbox_rls.sql`.

/** Instance-level, like `users`: no agency_id, no RLS. Only the token's SHA-256 is stored. */
export const userSessions = pgTable(
  'user_sessions',
  {
    /**
     * Set when the session began on a company's domain (80-company-brand door 5): it is worth
     * nothing on any other host, whoever answers for that domain later.
     */
    companyId: uuid('company_id').references(() => companies.id, { onDelete: 'cascade' }),
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: bytea('token_hash').notNull(),
    activeAgencyId: uuid('active_agency_id').references(() => agencies.id, {
      onDelete: 'set null',
    }),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('user_sessions_token_hash_key').on(t.tokenHash),
    index('user_sessions_user_idx').on(t.userId),
  ],
);

export const contacts = pgTable(
  'contacts',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    name: text('name'),
    /** Digits of the phone number, when known. */
    phone: text('phone'),
    /** Phone-number JID (`<digits>@s.whatsapp.net`). */
    jid: text('jid'),
    /** WhatsApp's anonymous id (`<n>@lid`). */
    lid: text('lid'),
    /** Custom field values keyed by `custom_fields.key` (08-crm door 1, AD-028). */
    customFields: jsonb('custom_fields').notNull().default(sql`'{}'::jsonb`),
    /** "Don't use bot" (11-bot criterion 30). */
    botDisabled: boolean('bot_disabled').notNull().default(false),
    /** "AI doesn't change this contact" (34-ai-extra-tools criterion 8, AD-051). */
    aiAutofillOff: boolean('ai_autofill_off').notNull().default(false),
    /** "Don't send to AI" (93-privacy criterion 30): no agent, transcription or filling of fields reads them. */
    aiOff: boolean('ai_off').notNull().default(false),
    /** The WhatsApp photo in object storage; null when there is none (61-crm-tools door 1). */
    photoKey: text('photo_key'),
    /** When WhatsApp was last asked for the photo. */
    photoCheckedAt: timestamp('photo_checked_at', { withTimezone: true }),
    /**
     * The WhatsApp ids came from asking about the typed phone, not from WhatsApp itself: until a
     * message exists the phone can still be corrected (61-crm-tools door 5).
     */
    waIdAsked: boolean('wa_id_asked').notNull().default(false),
    /** The address book name `name` was filled with (68-contact-names): never said to the customer. */
    savedName: text('saved_name'),
    /** The name the person uses on WhatsApp, kept also when `name` is another one. */
    pushName: text('push_name'),
    /** `store`: made by an order of the company's store (71-store-orders criterion 11). */
    source: text('source'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Not unique (08-crm break C1): a CRM rule must never make an inbound message fail.
    index('contacts_company_phone_idx').on(t.companyId, t.phone).where(sql`${t.phone} is not null`),
    uniqueIndex('contacts_company_jid_key').on(t.companyId, t.jid).where(sql`${t.jid} is not null`),
    uniqueIndex('contacts_company_lid_key').on(t.companyId, t.lid).where(sql`${t.lid} is not null`),
    uniqueIndex('contacts_id_tenant_key').on(t.id, t.agencyId, t.companyId),
  ],
);

export const groupAdmin = pgEnum('group_admin', ['member', 'admin', 'superadmin']);

/** A WhatsApp group a number belongs to (24-wa-groups door 1, AD-043). Not a CRM contact. */
export const waGroups = pgTable(
  'wa_groups',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    waNumberId: uuid('wa_number_id').notNull(),
    /** `<id>@g.us` */
    jid: text('jid').notNull(),
    /** Null until the gateway sends the metadata. */
    subject: text('subject'),
    description: text('description'),
    /** Only admins may send messages. */
    announce: boolean('announce').notNull().default(false),
    /** Only admins may edit the group's info. */
    restrictInfo: boolean('restrict_info').notNull().default(false),
    /** The business number is an admin of the group. */
    selfAdmin: boolean('self_admin').notNull().default(false),
    size: integer('size'),
    /** Set when the business number is no longer in the group. */
    leftAt: timestamp('left_at', { withTimezone: true }),
    /** Time of the event that last set `left_at` / `self_admin` (criterion 33). */
    selfStateAt: timestamp('self_state_at', { withTimezone: true }),
    /** Time of the last snapshot applied (criterion 12). */
    metadataAt: timestamp('metadata_at', { withTimezone: true }),
    /** The flow that answers in this group (25-group-bots door 1, AD-044); null: no bot. */
    botAgentId: uuid('bot_agent_id'),
    /** Words that call the bot without a mention (whole word, case and accent insensitive). */
    botKeywords: text('bot_keywords').array().notNull().default(sql`'{}'::text[]`),
    /** Who may call the bot: `all`, `only` (the listed participants) or `except` them. */
    botParticipantMode: text('bot_participant_mode').notNull().default('all'),
    /** Participant JIDs the mode lists. */
    botParticipants: text('bot_participants').array().notNull().default(sql`'{}'::text[]`),
    /** Set each time the flow is picked or changed: older messages never call the bot. */
    botSince: timestamp('bot_since', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('wa_groups_number_jid_key').on(t.waNumberId, t.jid),
    uniqueIndex('wa_groups_id_tenant_key').on(t.id, t.agencyId, t.companyId),
  ],
);

/** A participant of a WhatsApp group, by the id WhatsApp addresses them with (LID or phone JID). */
export const waGroupParticipants = pgTable(
  'wa_group_participants',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    groupId: uuid('group_id').notNull(),
    jid: text('jid').notNull(),
    /** The other form of the id (phone JID for a LID, or LID for a phone JID), when known. */
    altJid: text('alt_jid'),
    /** WhatsApp push name, learnt from the participant's messages. */
    name: text('name'),
    admin: groupAdmin('admin').notNull().default('member'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('wa_group_participants_group_jid_key').on(t.groupId, t.jid)],
);

export const conversationStatus = pgEnum('conversation_status', ['waiting', 'open', 'resolved']);
export const ownerType = pgEnum('owner_type', ['none', 'user', 'bot']);

export const conversations = pgTable(
  'conversations',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    waNumberId: uuid('wa_number_id').notNull(),
    /** The person of a one-to-one chat; null for a group (24-wa-groups door 1, AD-043). */
    contactId: uuid('contact_id'),
    /** The WhatsApp group of a group chat; exactly one of contact and group is set (CHECK). */
    groupId: uuid('group_id'),
    status: conversationStatus('status').notNull().default('waiting'),
    ownerType: ownerType('owner_type').notNull().default('none'),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull().defaultNow(),
    lastMessagePreview: text('last_message_preview'),
    unreadCount: integer('unread_count').notNull().default(0),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    /** The bot stays out until a human resolves or releases the conversation (11-bot door 1). */
    botHold: boolean('bot_hold').notNull().default(false),
    /** An attendant switched the bot off here; only an attendant clears it (12-bot-resolve). */
    botOff: boolean('bot_off').notNull().default(false),
    /** The re-entry windows count only what happened after this (12-bot-resolve criterion 3). */
    botSince: timestamp('bot_since', { withTimezone: true }),
    /** Older-history request state (26-history-sync door 1): idle, requested, failed, exhausted. */
    historyState: text('history_state').notNull().default('idle'),
    /** When `history_state` last changed. */
    historyAt: timestamp('history_at', { withTimezone: true }),
    /** The oldest raw item WhatsApp returned for this chat, the next request's anchor. */
    historyAnchor: jsonb('history_anchor'),
    /** The queue it waits in, or came from (58-inbox-queues door 1); composite FK in the migration. */
    queueId: uuid('queue_id'),
    /** Who had it last and gave it back: round-robin skips them (criterion 15). */
    queueSkipUserId: uuid('queue_skip_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    /** Given by round-robin and not opened by its owner yet (criterion 20). */
    autoAssignedAt: timestamp('auto_assigned_at', { withTimezone: true }),
    /** `bot_hold` before that assignment, restored if nobody opens it. */
    autoAssignedHold: boolean('auto_assigned_hold'),
    /** Moved to a queue by a person: the bot stays held until it is resolved (criterion 5). */
    queueHold: boolean('queue_hold').notNull().default(false),
    /** When it entered a queue whose bot has not started yet (75-queue-bot Shape 4). */
    queueBotAt: timestamp('queue_bot_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('conversations_number_contact_key').on(t.waNumberId, t.contactId),
    uniqueIndex('conversations_number_group_key').on(t.waNumberId, t.groupId),
    uniqueIndex('conversations_id_tenant_key').on(t.id, t.agencyId, t.companyId),
    index('conversations_contact_idx').on(t.contactId),
    index('conversations_list_idx').on(t.agencyId, t.status, t.lastMessageAt),
    index('conversations_company_list_idx').on(t.companyId, t.status, t.lastMessageAt),
    index('conversations_owner_idx').on(t.ownerUserId).where(sql`${t.ownerUserId} is not null`),
    index('conversations_queue_idx').on(t.queueId, t.status, t.lastMessageAt),
    index('conversations_auto_assigned_idx')
      .on(t.companyId, t.autoAssignedAt)
      .where(sql`${t.autoAssignedAt} is not null`),
    index('conversations_queue_bot_idx')
      .on(t.companyId, t.queueBotAt)
      .where(sql`${t.queueBotAt} is not null`),
  ],
);

export const messageDirection = pgEnum('message_direction', ['in', 'out', 'internal']);
export const messageAuthor = pgEnum('message_author', [
  'contact',
  'user',
  'phone',
  'bot',
  'system',
]);
export const messageStatus = pgEnum('message_status', [
  'pending',
  'sent',
  'delivered',
  'read',
  'failed',
]);

export const messages = pgTable(
  'messages',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    waNumberId: uuid('wa_number_id').notNull(),
    waMessageId: text('wa_message_id'),
    clientMessageId: uuid('client_message_id'),
    direction: messageDirection('direction').notNull(),
    authorType: messageAuthor('author_type').notNull(),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    /** WhatsApp kinds (`text`, `image`, ...) plus `note` and `event` for internal rows. */
    kind: text('kind').notNull(),
    text: text('text'),
    /** Caption, media metadata, location, quoted id, history event, reactions. */
    payload: jsonb('payload').notNull().default(sql`'{}'::jsonb`),
    status: messageStatus('status'),
    failureReason: text('failure_reason'),
    waTimestamp: timestamp('wa_timestamp', { withTimezone: true }),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    /** When a WhatsApp read receipt was queued for this inbound message (AD-027). */
    waReadSentAt: timestamp('wa_read_sent_at', { withTimezone: true }),
    /** When the bot consumed this customer message, so a retry never advances twice (criterion 19). */
    botTurnAt: timestamp('bot_turn_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('messages_read_pending_idx')
      .on(t.conversationId)
      .where(sql`${t.direction} = 'in' and ${t.waReadSentAt} is null`),
    uniqueIndex('messages_number_wa_id_key')
      .on(t.waNumberId, t.waMessageId)
      .where(sql`${t.waMessageId} is not null`),
    uniqueIndex('messages_client_id_key')
      .on(t.clientMessageId)
      .where(sql`${t.clientMessageId} is not null`),
    index('messages_conversation_idx').on(t.conversationId, t.createdAt),
    index('messages_author_idx')
      .on(t.authorUserId, t.createdAt)
      .where(sql`${t.authorUserId} is not null`),
  ],
);

// Accounts and access (05-accounts, AD-024, AD-025). RLS, the role check, the composite company
// FK and the SECURITY DEFINER helpers live in the hand-written migration `0007_accounts_rls.sql`.

export const invitations = pgTable(
  'invitations',
  {
    id: id(),
    agencyId: uuid('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'cascade' }),
    /** Null for a `master` invitation. */
    companyId: uuid('company_id'),
    email: text('email').notNull(),
    /** `master`, `admin` or `agent`. */
    role: text('role').notNull(),
    tokenHash: bytea('token_hash').notNull(),
    invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedUserId: uuid('accepted_user_id').references(() => users.id, { onDelete: 'set null' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('invitations_token_hash_key').on(t.tokenHash),
    index('invitations_agency_idx').on(t.agencyId, t.createdAt),
    index('invitations_company_idx').on(t.companyId, t.createdAt),
  ],
);

/** Instance-level, like `user_sessions`: no agency_id, no RLS. Only the token's SHA-256 is stored. */
export const passwordResets = pgTable(
  'password_resets',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: bytea('token_hash').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('password_resets_token_hash_key').on(t.tokenHash),
    index('password_resets_user_idx').on(t.userId),
  ],
);

/** Append-only (AD-025): the runtime role may select and insert, never update or delete. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: id(),
    /** Null for instance events (setup, agency created, a login with no agency). */
    agencyId: uuid('agency_id').references(() => agencies.id, { onDelete: 'cascade' }),
    companyId: uuid('company_id'),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorName: text('actor_name').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: uuid('target_id'),
    detail: jsonb('detail').notNull().default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_log_agency_idx').on(t.agencyId, t.createdAt.desc(), t.id),
    index('audit_log_company_idx').on(t.companyId, t.createdAt.desc(), t.id),
    index('audit_log_actor_idx').on(t.actorUserId, t.createdAt),
    // whether the customer has the link of a sale (92-sales-tabs)
    index('audit_log_link_send_idx')
      .on(t.targetId, t.createdAt.desc())
      .where(sql`action = 'deal.link_send'`),
  ],
);

// CRM (08-crm, AD-028). Company-scoped RLS and composite tenant FKs live in the hand-written
// migration `0011_crm_rls.sql`.

export const tags = pgTable(
  'tags',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    name: text('name').notNull(),
    color: text('color').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('tags_company_name_key').on(t.companyId, sql`lower(${t.name})`),
    uniqueIndex('tags_id_tenant_key').on(t.id, t.agencyId, t.companyId),
  ],
);

export const contactTags = pgTable(
  'contact_tags',
  {
    contactId: uuid('contact_id').notNull(),
    tagId: uuid('tag_id').notNull(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.contactId, t.tagId] }),
    index('contact_tags_tag_idx').on(t.tagId),
  ],
);

/**
 * A tag name the AI suggested and what the team decided (64-tag-suggestions door 1, AD-083);
 * `tagId` only when applied: the tag it became, or the one its tag was joined into. Tenant keys,
 * checks and RLS are hand-written in the migration.
 */
export const tagSuggestions = pgTable(
  'tag_suggestions',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    name: text('name').notNull(),
    /** `tagKey` of the name: spellings of one name share it. */
    nameKey: text('name_key').notNull(),
    status: text('status').$type<'open' | 'applied' | 'dismissed'>().notNull().default('open'),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
    tagId: uuid('tag_id'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('tag_suggestions_company_key').on(t.companyId, t.nameKey),
    uniqueIndex('tag_suggestions_id_tenant_key').on(t.id, t.agencyId, t.companyId),
    index('tag_suggestions_tag_idx').on(t.tagId),
  ],
);

export const tagSuggestionContacts = pgTable(
  'tag_suggestion_contacts',
  {
    suggestionId: uuid('suggestion_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.suggestionId, t.contactId] }),
    index('tag_suggestion_contacts_contact_idx').on(t.contactId),
  ],
);

/** Two tags that look alike, found by the daily job (64-tag-suggestions door 2); `tagA < tagB`. */
export const tagMergeSuggestions = pgTable(
  'tag_merge_suggestions',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    tagA: uuid('tag_a').notNull(),
    tagB: uuid('tag_b').notNull(),
    reason: text('reason').$type<'spelling' | 'words'>().notNull(),
    status: text('status').$type<'open' | 'dismissed'>().notNull().default('open'),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('tag_merge_suggestions_pair_key').on(t.tagA, t.tagB),
    index('tag_merge_suggestions_b_idx').on(t.tagB),
    index('tag_merge_suggestions_company_idx').on(t.companyId),
  ],
);

/**
 * Other WhatsApp ids a contact answers to after a merge (60-contact-merge door 1, AD-079): the
 * losing `jid`/`lid` of a joined contact. `seen` is false for an id made from the phone an admin
 * joined to a LID-only contact, which WhatsApp never showed for that person.
 */
export const contactWaIds = pgTable(
  'contact_wa_ids',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    waId: text('wa_id').notNull(),
    seen: boolean('seen').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('contact_wa_ids_company_wa_id_key').on(t.companyId, t.waId),
    index('contact_wa_ids_contact_idx').on(t.contactId),
  ],
);

/** Where a merged contact or conversation went (door 2): old links and open screens follow it. */
export const mergedRecords = pgTable(
  'merged_records',
  {
    oldId: uuid('old_id').primaryKey(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    /** `contact` or `conversation`. */
    kind: text('kind').notNull(),
    newId: uuid('new_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('merged_records_new_idx').on(t.newId)],
);

/**
 * A contact that was erased (93-privacy door 1, AD-113): that it happened, when and by whom, with counts and
 * without the person. The runtime role can only add and read.
 */
export const erasures = pgTable(
  'erasures',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    /** The id the contact had: nothing answers to it any more. */
    contactId: uuid('contact_id').notNull(),
    /** `request` (the person asked), `delete` (one who never wrote) or `retention`. */
    kind: text('kind').notNull(),
    /**
     * Of a `request` only: keyed hashes of the person's WhatsApp ids and e-mails (`person-keys.ts`), so what
     * is from before the erasure is not stored again.
     */
    personKeys: text('person_keys').array().notNull().default(sql`'{}'::text[]`),
    counts: jsonb('counts').$type<Record<string, number>>().notNull().default(sql`'{}'::jsonb`),
    erasedBy: uuid('erased_by').references(() => users.id, { onDelete: 'set null' }),
    erasedByName: text('erased_by_name').notNull(),
    erasedAt: timestamp('erased_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index('erasures_company_idx').on(t.companyId, t.erasedAt),
    index('erasures_contact_idx').on(t.contactId),
    index('erasures_keys_idx').using('gin', t.personKeys),
  ],
);

/**
 * What a person asked about their data (93-privacy door 5). No free text: it would hold the data again. The
 * contact goes away with an erasure; the request stays.
 */
export const privacyRequests = pgTable(
  'privacy_requests',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    contactId: uuid('contact_id'),
    /** `access`, `copy`, `correction`, `erasure`, `objection` or `other`. */
    kind: text('kind').notNull(),
    receivedOn: date('received_on', { mode: 'string' }).notNull(),
    dueOn: date('due_on', { mode: 'string' }).notNull(),
    /** Null while it is open: `done`, or why it was refused (`legal_duty`, `identity`, `repeated`). */
    outcome: text('outcome'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closedBy: uuid('closed_by').references(() => users.id, { onDelete: 'set null' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('privacy_requests_company_idx').on(t.companyId, t.dueOn),
    index('privacy_requests_contact_idx').on(t.contactId),
  ],
);

/** Files whose row is gone (93-privacy door 4): the worker deletes each twice, an hour apart. */
export const fileDeletions = pgTable(
  'file_deletions',
  {
    key: text('key').primaryKey(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    /** How many times it was deleted. */
    passes: integer('passes').notNull().default(0),
  },
  (t) => [index('file_deletions_due_idx').on(t.companyId, t.dueAt)],
);

/** Pairs an admin said are two people (door 3); `contact_a` < `contact_b` (CHECK). */
export const contactDistinct = pgTable(
  'contact_distinct',
  {
    contactA: uuid('contact_a').notNull(),
    contactB: uuid('contact_b').notNull(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.contactA, t.contactB] }),
    index('contact_distinct_b_idx').on(t.contactB),
  ],
);

export const customFieldType = pgEnum('custom_field_type', [
  'text',
  'number',
  'date',
  'select',
  'boolean',
  'multiselect',
  'email',
  'url',
  'money',
]);

export const customFields = pgTable(
  'custom_fields',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    /** Immutable; `^[a-z][a-z0-9_]{0,39}$`. */
    key: text('key').notNull(),
    label: text('label').notNull(),
    /** Immutable. */
    type: customFieldType('type').notNull(),
    /** Options of a `select` or `multiselect` field; `[]` otherwise. */
    options: jsonb('options').notNull().default(sql`'[]'::jsonb`),
    position: integer('position').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('custom_fields_company_key_key').on(t.companyId, t.key)],
);

/**
 * The company's fields of a deal (63-sales-pipelines door 3, AD-082): the columns and rules of
 * `custom_fields`, in their own table so no reader of contact fields can meet one.
 */
export const dealFields = pgTable(
  'deal_fields',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    type: customFieldType('type').notNull(),
    options: jsonb('options').notNull().default(sql`'[]'::jsonb`),
    position: integer('position').notNull().default(0),
    /** In the form of a new deal too (84-new-deal-form criterion 14). */
    showOnCreate: boolean('show_on_create').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('deal_fields_company_key_key').on(t.companyId, t.key)],
);

// Sales funnel (09-sales, AD-029). Company-scoped RLS, composite tenant FKs and checks live in the
// hand-written migration `0013_sales_rls.sql`.

export const pipelines = pgTable(
  'pipelines',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    name: text('name').notNull(),
    /** One default funnel per company: where a deal with no funnel named goes (door 1). */
    isDefault: boolean('is_default').notNull().default(false),
    /** Order among the company's funnels (63-sales-pipelines door 1). */
    position: integer('position').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('pipelines_company_default_key').on(t.companyId).where(sql`${t.isDefault}`),
    uniqueIndex('pipelines_company_name_key').on(t.companyId, sql`lower(${t.name})`),
    uniqueIndex('pipelines_id_tenant_key').on(t.id, t.agencyId, t.companyId),
  ],
);

export const stages = pgTable(
  'stages',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    pipelineId: uuid('pipeline_id').notNull(),
    name: text('name').notNull(),
    position: integer('position').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('stages_pipeline_name_key').on(t.pipelineId, sql`lower(${t.name})`),
    uniqueIndex('stages_id_tenant_key').on(t.id, t.pipelineId, t.agencyId, t.companyId),
  ],
);

export const dealStatus = pgEnum('deal_status', ['open', 'won', 'lost']);

export const deals = pgTable(
  'deals',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    pipelineId: uuid('pipeline_id').notNull(),
    stageId: uuid('stage_id').notNull(),
    contactId: uuid('contact_id').notNull(),
    conversationId: uuid('conversation_id'),
    title: text('title').notNull(),
    /** BRL cents, 0..99 999 999 999; null = no value. */
    valueCents: bigint('value_cents', { mode: 'number' }),
    ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
    status: dealStatus('status').notNull().default('open'),
    lostReason: text('lost_reason'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** The bot run whose AI created it (18-ai-tools criterion 17): at most 3 per run. */
    createdByRunId: uuid('created_by_run_id'),
    /**
     * Manual order in its stage (48-screen-layout door 1, AD-064): ascending, new deals get the
     * lowest minus one, a move takes the midpoint of its neighbours (`positionBetween`).
     */
    position: doublePrecision('position').notNull().default(0),
    /** The day the company expects to close it; a day, never an instant (63-sales-pipelines door 2). */
    expectedCloseOn: date('expected_close_on', { mode: 'string' }),
    /** Values by `deal_fields.key`. */
    customFields: jsonb('custom_fields').notNull().default(sql`'{}'::jsonb`),
    /** Off the products' sum, in cents (70-store-sale-link door 4). */
    discountCents: bigint('discount_cents', { mode: 'number' }).notNull().default(0),
    /** Agreed shipping; null = none agreed, the customer chooses it in the store; 0 = free. */
    shippingCents: bigint('shipping_cents', { mode: 'number' }),
    /** Money that already came in outside the store; null = not received. */
    receivedCents: bigint('received_cents', { mode: 'number' }),
    /** The form that created it, so a repeat never makes another (84-new-deal-form criterion 6). */
    requestId: uuid('request_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('deals_company_request_key').on(t.companyId, t.requestId),
    index('deals_board_idx').on(t.stageId, t.status, t.updatedAt),
    index('deals_order_idx').on(t.stageId, t.status, t.position),
    index('deals_contact_idx').on(t.contactId),
    index('deals_created_by_run_idx').on(t.createdByRunId),
    // target of the tenant FK of deal_items
    uniqueIndex('deals_id_tenant_key').on(t.id, t.agencyId, t.companyId),
  ],
);

/**
 * The online store of a company (69-store-products door 1, AD-088). One per company, kept by the
 * company's lock in `stores.ts` and not by an index, so a second one needs no migration. Its id will
 * be part of the address the store calls: edited or turned off, never deleted. The secrets are sealed
 * under HKDF info `stores/v1`, AAD `stores:<id>:<column>`, and never read back.
 */
export const stores = pgTable(
  'stores',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    /** Up to the contract's routes, no final slash. */
    baseUrl: text('base_url').notNull(),
    active: boolean('active').notNull().default(false),
    /** Signs what we send to the store. */
    sendSecret: bytea('send_secret'),
    /** Signs what the store sends to us. */
    receiveSecret: bytea('receive_secret'),
    /** What we read the store with. */
    readKey: bytea('read_key').notNull(),
    /** What the store reads us with. */
    feedKey: bytea('feed_key'),
    /** Last check with this address and key; null after they change. */
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    /** Why the last check failed; null when it passed. */
    checkCode: text('check_code'),
    /** The name the store gave in the last check that passed. */
    storeName: text('store_name'),
    /** Grows with every change but a check: a read that began before one is thrown away. */
    revision: integer('revision').notNull().default(1),
    /** Won deals are sent to the store (70-store-sale-link S1); deals won before `sending_since` never. */
    sending: boolean('sending').notNull().default(false),
    sendingSince: timestamp('sending_since', { withTimezone: true }),
    /** An admin chose not to send: turning the store on then leaves `sending` off (AD-131). */
    sendingPaused: boolean('sending_paused').notNull().default(false),
    /** When the store at this origin was connected: sales and prices from before are of another. */
    siteSince: timestamp('site_since', { withTimezone: true }).notNull().defaultNow(),
    /** The limits of the last good read of the store. */
    limits: jsonb('limits'),
    /** The largest discount an agent gives; an admin goes up to the store's own limit. */
    agentDiscountPercent: integer('agent_discount_percent').notNull().default(10),
    agentsMarkReceived: boolean('agents_mark_received').notNull().default(false),
    /** Key of the contact field sent as the e-mail; null = no e-mail is sent. */
    emailField: text('email_field'),
    /** The whole store waits until then, after `hold_count` failures in a row of the store itself. */
    holdUntil: timestamp('hold_until', { withTimezone: true }),
    holdCount: integer('hold_count').notNull().default(0),
    holdCode: text('hold_code'),
    /** The last message of the store that was not accepted (71-store-orders criterion 6). */
    refusedAt: timestamp('refused_at', { withTimezone: true }),
    refusedCode: text('refused_code'),
    /** Contacts wait apart, so they never hold a sale (72-store-contacts criterion 11). */
    contactsHoldUntil: timestamp('contacts_hold_until', { withTimezone: true }),
    contactsHoldCount: integer('contacts_hold_count').notNull().default(0),
    contactsHoldCode: text('contacts_hold_code'),
    /** The last position given to a change, and when the store last read them (72 door 2). */
    feedPosition: bigint('feed_position', { mode: 'number' }).notNull().default(0),
    feedReadAt: timestamp('feed_read_at', { withTimezone: true }),
    /** `https://<domain>` the store called us at last (AD-097). */
    panelHeard: text('panel_heard'),
    /** The one its contacts are told with: the sweep makes it `panel_heard` and tells them again. */
    panelOrigin: text('panel_origin'),
    /** Sends what the store asks to a contact without a conversation (AD-098); null = nobody chose. */
    defaultNumberId: uuid('default_number_id'),
    /** With a test store, the only numbers that receive what it asks: digits with the country code. */
    testNumbers: text('test_numbers').array().notNull().default(sql`'{}'::text[]`),
    /** The store is told what happened to messages it asked from then on; null = it is not. */
    tellMessagesSince: timestamp('tell_messages_since', { withTimezone: true }),
    /** The last message with a good signature (73-store-check criterion 8). */
    heardAt: timestamp('heard_at', { withTimezone: true }),
    /** Where the check of the orders goes on from; null = from the beginning. */
    ordersPoint: text('orders_point'),
    ordersDueAt: timestamp('orders_due_at', { withTimezone: true }).notNull().defaultNow(),
    /** Failures in a row. */
    ordersAttempts: integer('orders_attempts').notNull().default(0),
    /** The check that began and did not end well yet; kept while it fails. */
    ordersRunId: uuid('orders_run_id'),
    /** Null while it waits to be tried again. */
    ordersRunSince: timestamp('orders_run_since', { withTimezone: true }),
    ordersRunFound: integer('orders_run_found').notNull().default(0),
    /** It reads from the beginning, which happens once a week (criterion 3a). */
    ordersRunFull: boolean('orders_run_full').notNull().default(false),
    ordersFullAt: timestamp('orders_full_at', { withTimezone: true }),
    /** The last check that ended well, and how many orders it corrected. */
    ordersCheckedAt: timestamp('orders_checked_at', { withTimezone: true }),
    ordersFound: integer('orders_found').notNull().default(0),
    /** Why the last try failed; null when it did not. */
    ordersCode: text('orders_code'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('stores_company_idx').on(t.companyId),
    uniqueIndex('stores_id_tenant_key').on(t.id, t.agencyId, t.companyId),
  ],
);

/** A product of the store on a deal, with the name and price of `priced_at` (69 door 1). */
export const dealItems = pgTable(
  'deal_items',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    dealId: uuid('deal_id').notNull(),
    storeId: uuid('store_id').notNull(),
    /** The store's own id of what is sold. */
    variantId: text('variant_id').notNull(),
    name: text('name').notNull(),
    variant: text('variant').notNull().default(''),
    /** BRL cents, of one unit. */
    priceCents: bigint('price_cents', { mode: 'number' }).notNull(),
    quantity: integer('quantity').notNull(),
    position: integer('position').notNull(),
    pricedAt: timestamp('priced_at', { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex('deal_items_variant_key').on(t.dealId, t.storeId, t.variantId)],
);

/**
 * Where a change stands in what the store reads (72-store-contacts S4). A trigger dates it and clears the
 * position whenever `version` changes; only the reader gives a new one.
 */
const feedColumns = () => ({
  changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
  feedPosition: bigint('feed_position', { mode: 'number' }),
});

/**
 * A deal as the store knows it (70-store-sale-link doors 2 and 3): what must be told, how the last try
 * went and what the store answered. The trigger `track_deal_sale` writes it in the transaction of
 * the change, so it is the outbox too. No FK to `deals`: the store must hear that a deal was deleted.
 */
export const dealSales = pgTable(
  'deal_sales',
  {
    dealId: uuid('deal_id').primaryKey(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    storeId: uuid('store_id').notNull(),
    /** Grows with every change the store must see. */
    version: integer('version').notNull().default(1),
    /** Hash of what the store sees of the deal; `lost` when it is not a sale. */
    shape: text('shape').notNull(),
    won: boolean('won').notNull(),
    /** Up to where the store answered for good, a refusal included. */
    settledVersion: integer('settled_version').notNull().default(0),
    /** The newest version of an answer of the store. */
    acceptedVersion: integer('accepted_version').notNull().default(0),
    /** The message of `version`, the same in every attempt. */
    messageId: uuid('message_id').notNull().defaultRandom(),
    attempts: integer('attempts').notNull().default(0),
    /** When it may be tried; null = given up, until somebody presses "Try again". */
    nextAt: timestamp('next_at', { withTimezone: true }).defaultNow(),
    failingSince: timestamp('failing_since', { withTimezone: true }),
    /** A request left, so the store may know this sale; never cleared for the same store. */
    triedAt: timestamp('tried_at', { withTimezone: true }),
    /** Why it waits, was given up or was refused. */
    code: text('code'),
    field: text('field'),
    /** When this sale began in the store of that moment (compared with `stores.site_since`). */
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    state: text('state'),
    problem: text('problem'),
    pending: boolean('pending').notNull().default(false),
    orderNumber: text('order_number'),
    itemsCents: bigint('items_cents', { mode: 'number' }),
    /** Whoever has it opens the purchase: sealed, AAD `deal_sales:<deal>:link`. */
    link: bytea('link'),
    /** SHA-256 of the link, to find it in a text without opening it. */
    linkHash: text('link_hash'),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    /** The last request of the store's panel applied to it (79-store-sales); none when it began here. */
    requestId: uuid('request_id'),
    /** When somebody last asked for a new link. */
    renewedAt: timestamp('renewed_at', { withTimezone: true }),
    /** When its link last left by WhatsApp from here (81-store-link-sent). */
    linkSentAt: timestamp('link_sent_at', { withTimezone: true }),
    /** The version that only recorded a send over one the store had answered: that answer still holds. */
    quietVersion: integer('quiet_version'),
    /** As `shape`, without the contact; `changed_version` is the version that last changed it. */
    termsShape: text('terms_shape'),
    changedVersion: integer('changed_version').notNull().default(1),
    ...feedColumns(),
  },
  (t) => [
    index('deal_sales_due_idx').on(t.storeId, t.nextAt).where(sql`settled_version < version`),
    index('deal_sales_feed_idx').on(t.storeId, t.feedPosition),
    index('deal_sales_link_idx').on(t.companyId, t.linkHash),
  ],
);

/**
 * A contact who bought, as the store knows them (72-store-contacts): ids and versions, no contact data. Only
 * `track_store_contact` starts a row or a version. No FK to `contacts`: the store must hear that one was
 * deleted; none to `stores`, whose lock a trigger must not wait for.
 */
export const storeContacts = pgTable(
  'store_contacts',
  {
    contactId: uuid('contact_id').primaryKey(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    storeId: uuid('store_id').notNull(),
    version: integer('version').notNull().default(1),
    /** Hash of what the store sees of the contact. */
    shape: text('shape').notNull(),
    deleted: boolean('deleted').notNull().default(false),
    /** The queue, as in `deal_sales`. */
    settledVersion: integer('settled_version').notNull().default(0),
    /** The newest one the store took; 0 while it has nothing of this contact. */
    acceptedVersion: integer('accepted_version').notNull().default(0),
    messageId: uuid('message_id').notNull().defaultRandom(),
    attempts: integer('attempts').notNull().default(0),
    nextAt: timestamp('next_at', { withTimezone: true }).defaultNow(),
    failingSince: timestamp('failing_since', { withTimezone: true }),
    /** Data of this person left, by a message, inside a sale or by a reading: the store may know them. */
    triedAt: timestamp('tried_at', { withTimezone: true }),
    code: text('code'),
    field: text('field'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    ...feedColumns(),
  },
  (t) => [
    index('store_contacts_due_idx').on(t.storeId, t.nextAt).where(sql`settled_version < version`),
    index('store_contacts_feed_idx').on(t.storeId, t.feedPosition),
  ],
);

/**
 * A WhatsApp message the store asked for (78-store-messages, AD-098). It outlives the message: the same
 * `request_id` is always answered with what happened to it. Its text is only in `messages`.
 */
export const storeMessages = pgTable(
  'store_messages',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    storeId: uuid('store_id').notNull(),
    requestId: uuid('request_id').notNull(),
    chatMessageId: uuid('chat_message_id').notNull(),
    /** Of the contract, only for the record: a deal's id that may not be ours. */
    purpose: text('purpose').notNull(),
    saleId: text('sale_id'),
    orderNumber: bigint('order_number', { mode: 'number' }),
    requestedBy: text('requested_by').notNull(),
    /** The store's own id of who clicked; never read here. */
    requestedById: text('requested_by_id'),
    /** Hashes of the addresses in the text, which no model may read. */
    linkHashes: text('link_hashes').array().notNull().default(sql`'{}'::text[]`),
    /** `queued`, `sent` or `failed`; written by the trigger on `messages`. */
    status: text('status').notNull().default('queued'),
    error: text('error'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** The queue of `message.changed`, as in `deal_sales`: the first version has nothing to tell. */
    version: integer('version').notNull().default(1),
    settledVersion: integer('settled_version').notNull().default(1),
    messageId: uuid('message_id').notNull().defaultRandom(),
    attempts: integer('attempts').notNull().default(0),
    nextAt: timestamp('next_at', { withTimezone: true }).defaultNow(),
    failingSince: timestamp('failing_since', { withTimezone: true }),
    triedAt: timestamp('tried_at', { withTimezone: true }),
    code: text('code'),
    field: text('field'),
    startedAt: timestamp('started_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    uniqueIndex('store_messages_request_key').on(t.storeId, t.requestId),
    uniqueIndex('store_messages_chat_key').on(t.chatMessageId),
    index('store_messages_due_idx').on(t.storeId, t.nextAt).where(sql`settled_version < version`),
    index('store_messages_waiting_idx').on(t.expiresAt).where(sql`status = 'queued'`),
    index('store_messages_links_idx').on(t.companyId).where(sql`link_hashes <> '{}'`),
    index('store_messages_sale_idx').on(t.companyId, t.saleId).where(sql`sale_id is not null`),
  ],
);

/**
 * A sale, or the end of one, that somebody asked for in the store's panel (79-store-sales): one row for each
 * request that was applied. It outlives its deal, so a repeat never makes another.
 */
export const storeRequests = pgTable(
  'store_requests',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    storeId: uuid('store_id').notNull(),
    requestId: uuid('request_id').notNull(),
    /** `create`, `change` or `loss`. */
    kind: text('kind').notNull(),
    dealId: uuid('deal_id').notNull(),
    requestedBy: text('requested_by').notNull(),
    /** The store's own id of who clicked; never read here. */
    requestedById: text('requested_by_id'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('store_requests_request_key').on(t.storeId, t.requestId),
    index('store_requests_deal_idx').on(t.dealId, t.createdAt),
  ],
);

/**
 * An order of the store, as its newest message told it (71-store-orders, AD-090). `number` counts within
 * `origin`: another store at the same connection has its own.
 */
export const storeOrders = pgTable(
  'store_orders',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    storeId: uuid('store_id').notNull(),
    origin: text('origin').notNull(),
    number: bigint('number', { mode: 'number' }).notNull(),
    version: bigint('version', { mode: 'number' }).notNull(),
    /** As sent: a deal's id, that may be deleted or never ours. Always read with the company. */
    saleId: text('sale_id'),
    /** Null: never linked (`contact_via` null too), or its contact was deleted. */
    contactId: uuid('contact_id'),
    /** `contact`, `sale`, `phone`, `email`, `created`, `person`, or `erased`: its buyer was (AD-113). */
    contactVia: text('contact_via'),
    status: text('status').notNull(),
    withdrawalAskedAt: timestamp('withdrawal_asked_at', { withTimezone: true }),
    /** Money came in at some moment, whatever the status is now. */
    wasPaid: boolean('was_paid').notNull(),
    orderedAt: timestamp('ordered_at', { withTimezone: true }).notNull(),
    /** What only a screen reads: `StoreOrder` of the store contract. */
    data: jsonb('data').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('store_orders_number_key').on(t.storeId, t.origin, t.number),
    index('store_orders_contact_idx').on(t.contactId, t.orderedAt),
    index('store_orders_sale_idx').on(t.companyId, t.saleId),
    index('store_orders_company_idx').on(t.companyId, t.orderedAt),
  ],
);

/**
 * What went to a store and came from it, one row for each message (73-store-check, AD-093): ids, order
 * numbers and codes only. `store_id` has no key, so writing one waits for nobody who holds the store.
 */
export const storeEvents = pgTable(
  'store_events',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    storeId: uuid('store_id').notNull(),
    /** `out` or `in`. */
    direction: text('direction').notNull(),
    /** The message, or what is counted together. */
    key: text('key').notNull(),
    type: text('type').notNull(),
    /** The deal or contact; it may be gone. */
    recordId: uuid('record_id'),
    /** The order. */
    number: bigint('number', { mode: 'number' }),
    version: bigint('version', { mode: 'number' }),
    /** `done`, `known` (nothing to change), `refused` (never again) or `failed`. */
    result: text('result').notNull(),
    code: text('code'),
    field: text('field'),
    /** An order that a check found, not a message. */
    byCheck: boolean('by_check').notNull().default(false),
    /** Attempts; of a check, the orders it corrected. */
    count: integer('count').notNull().default(1),
    firstAt: timestamp('first_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    at: timestamp('at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [
    uniqueIndex('store_events_key').on(t.storeId, t.direction, t.key),
    index('store_events_company_idx').on(t.companyId, t.at, t.id),
    index('store_events_at_idx').on(t.at),
  ],
);

// Bot by flow (11-bot door 1, AD-032). RLS and composite tenant FKs live in the hand-written
// migration `0015_bot_rls.sql`.

export const botAgentKind = pgEnum('bot_agent_kind', ['flow']);
export const botEntryMode = pgEnum('bot_entry_mode', ['always', 'off_hours', 'after_minutes']);

export const botAgents = pgTable(
  'bot_agents',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    name: text('name').notNull(),
    kind: botAgentKind('kind').notNull().default('flow'),
    /** Flow JSON v1 (door 3), validated by `checkFlow` on every save. */
    flow: jsonb('flow').notNull(),
    /** Incremented on every flow save. */
    flowVersion: integer('flow_version').notNull().default(1),
    active: boolean('active').notNull().default(false),
    entryMode: botEntryMode('entry_mode').notNull().default('always'),
    entryMinutes: integer('entry_minutes'),
    timezone: text('timezone').notNull().default('America/Sao_Paulo'),
    /** Weekday (0 = Sunday) -> list of `HH:MM-HH:MM`; a missing day is closed. */
    hours: jsonb('hours').notNull().default(sql`'{}'::jsonb`),
    maxMessages: integer('max_messages').notNull().default(20),
    /** Hours after a run's end before a new 1:1 run (33-bot-fixes-reports door 1, AD-050); 1..168. */
    reentryHours: integer('reentry_hours').notNull().default(12),
    /** "Simulate an attendant" (43-bot-typing door 1, AD-059): plan each message with a wait and typing. */
    simulateTyping: boolean('simulate_typing').notNull().default(false),
    /** Wait before a reply, whole seconds 1..120 (CHECK in migration 0037). */
    replyDelayMinS: integer('reply_delay_min_s').notNull().default(3),
    replyDelayMaxS: integer('reply_delay_max_s').notNull().default(12),
    handoffKeywords: text('handoff_keywords')
      .array()
      .notNull()
      .default(sql`'{atendente,humano,pessoa}'::text[]`),
    /** Block positions of the flow canvas (49-flow-canvas door 1, AD-063); null = auto layout. */
    layout: jsonb('layout'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('bot_agents_company_idx').on(t.companyId),
    uniqueIndex('bot_agents_id_tenant_key').on(t.id, t.agencyId, t.companyId),
  ],
);

/**
 * The credential vault of a company (51-http-integrations door 1): `secret` seals JSON
 * `{value}` or `{username, password}` with AAD `http_credentials:<id>:secret`; never read back.
 */
export const httpCredentials = pgTable(
  'http_credentials',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    name: text('name').notNull(),
    /** `header`, `bearer` or `basic` (CHECK). */
    kind: text('kind').notNull(),
    /** The only site the credential is sent to: `host` or `host:port`. */
    host: text('host').notNull(),
    /** The header of a `header` credential; null for the other kinds. */
    headerName: text('header_name'),
    secret: bytea('secret').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('http_credentials_name_key').on(t.companyId, sql`lower(${t.name})`)],
);

/** One variable a webhook takes from the request: a dotted path and the name it gets in the flow. */
export interface WebhookVar {
  path: string;
  name: string;
}

/**
 * An address another system calls to start a flow (51-http-integrations door 3). The secret of the
 * address is checked against its SHA-256 hash and kept sealed to be shown again (AD-123); it and the
 * sender's signature secret are sealed under HKDF info `bot_webhooks/v1`, each with its own AAD. Tenant keys in the migration.
 */
export const botWebhooks = pgTable(
  'bot_webhooks',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    agentId: uuid('agent_id').notNull(),
    waNumberId: uuid('wa_number_id').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    secretHash: bytea('secret_hash').notNull(),
    /** The same secret, sealed, to show the address again; null on one made before 105. */
    secret: bytea('secret'),
    signHeader: text('sign_header'),
    signSecret: bytea('sign_secret'),
    phonePath: text('phone_path').notNull(),
    namePath: text('name_path'),
    vars: jsonb('vars').$type<WebhookVar[]>().notNull().default([]),
    /** "Start conversations with new contacts" (criterion 28). */
    allowNew: boolean('allow_new').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('bot_webhooks_agent_idx').on(t.agentId),
    index('bot_webhooks_number_idx').on(t.waNumberId),
    uniqueIndex('bot_webhooks_name_key').on(t.agentId, sql`lower(${t.name})`),
  ],
);

/** What a webhook took from a request; erased once the call is done (criterion 26). */
export interface WebhookInput {
  phone: string;
  name: string | null;
  vars: Record<string, string>;
}

/** Requests a webhook received (door 4), kept 30 days without their content. */
export const botWebhookCalls = pgTable(
  'bot_webhook_calls',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    /** Null once the webhook is deleted: the call still counts for the number's daily cap. */
    webhookId: uuid('webhook_id').references(() => botWebhooks.id, { onDelete: 'set null' }),
    waNumberId: uuid('wa_number_id').notNull(),
    /** Hash of the sender's key or of the body; null on a refused or repeated request. */
    dedupe: text('dedupe'),
    /** `pending`, `started`, `skipped`, `refused` or `repeated`. */
    status: text('status').notNull(),
    reason: text('reason'),
    input: jsonb('input').$type<WebhookInput>(),
    conversationId: uuid('conversation_id'),
    runId: uuid('run_id'),
    /** When the call took one of the number's daily places for new people (criterion 28). */
    newAt: timestamp('new_at', { withTimezone: true }),
    createdAt: createdAt(),
    doneAt: timestamp('done_at', { withTimezone: true }),
  },
  (t) => [
    index('bot_webhook_calls_webhook_idx').on(t.webhookId, t.createdAt),
    index('bot_webhook_calls_dedupe_idx').on(t.webhookId, t.dedupe),
    index('bot_webhook_calls_new_idx').on(t.waNumberId, t.newAt),
    index('bot_webhook_calls_company_idx').on(t.companyId, t.createdAt),
    index('bot_webhook_calls_conversation_idx').on(t.conversationId, t.createdAt),
  ],
);

export const botRuns = pgTable(
  'bot_runs',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    /** Null once the agent is deleted; the run keeps its history (criterion 23). */
    agentId: uuid('agent_id'),
    agentName: text('agent_name').notNull(),
    /** In a group: the participant JID the run serves (25-group-bots door 2); null for 1:1. */
    participant: text('participant'),
    /**
     * `message`: the number's flow; `webhook`: the webhook's (51 door 5); `queue`: the flow of
     * `queue_id` (75-queue-bot).
     */
    trigger: text('trigger').notNull().default('message'),
    queueId: uuid('queue_id'),
    flowVersion: integer('flow_version').notNull(),
    /** Run state of `@superbaileys/bot-engine` (step, variables, answers, retries). */
    state: jsonb('state').notNull(),
    messagesSent: integer('messages_sent').notNull().default(0),
    /** Bot turns so far; the idle job of an older turn is a no-op (criterion 41). */
    turn: integer('turn').notNull().default(0),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endReason: text('end_reason'),
  },
  (t) => [
    uniqueIndex('bot_runs_active_key').on(t.conversationId).where(sql`${t.endedAt} is null`),
    index('bot_runs_conversation_idx').on(t.conversationId, t.startedAt),
    // bot reports read a company's runs by start time (33-bot-fixes-reports door 2)
    index('bot_runs_company_started_idx').on(t.companyId, t.startedAt),
  ],
);

/**
 * AI provider connections of the platform (13-ai-agents door 1, AD-034), written by the super-admin.
 * `workspaceAiConnections` says which workspaces may use each (118-workspaces-only).
 */
export const aiConnections = pgTable(
  'ai_connections',
  {
    id: id(),
    /** For the version before alone, which sees only its agency's: null when there are several. */
    agencyId: uuid('agency_id').references(() => agencies.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    /** One of `@superbaileys/ai` PRESET_IDS. */
    preset: text('preset').notNull(),
    baseUrl: text('base_url').notNull(),
    /** AES-256-GCM (door 2): HKDF info `ai_connections/v1`, AAD `ai_connections:<id>:api_key`. */
    apiKey: bytea('api_key'),
    /** Last 4 characters of the key; the only part that ever leaves the server. */
    keyHint: text('key_hint'),
    defaultModel: text('default_model'),
    monthlyTokensPerCompany: bigint('monthly_tokens_per_company', { mode: 'number' })
      .notNull()
      .default(2_000_000),
    /** Audio minutes a company may transcribe per UTC month (27-audio-transcription door 3); 0 blocks. */
    monthlyAudioMinutesPerCompany: integer('monthly_audio_minutes_per_company')
      .notNull()
      .default(300),
    /** Models a master marked as accepting images (76-ai-vision door 1, AD-096). */
    imageModels: text('image_models').array().notNull().default(sql`'{}'::text[]`),
    /** Models the provider itself said accept images, from its last answer (76-ai-vision door 1). */
    knownImageModels: text('known_image_models').array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('ai_connections_name_key').on(t.agencyId, t.name),
    uniqueIndex('ai_connections_id_agency_key').on(t.id, t.agencyId),
  ],
);

/**
 * The workspaces that may use a connection. An agent and a transcription setting point here too
 * (migration 0081), so none can keep a connection its workspace may not use.
 */
export const workspaceAiConnections = pgTable(
  'workspace_ai_connections',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => aiConnections.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.connectionId] }),
    index('workspace_ai_connections_connection_idx').on(t.connectionId),
  ],
);

/** AI agents of a company (13-ai-agents door 1); composite FK to the connection in 0018. */
export const aiAgents = pgTable(
  'ai_agents',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    name: text('name').notNull(),
    connectionId: uuid('connection_id').notNull(),
    model: text('model').notNull().default(''),
    instructions: text('instructions').notNull().default(''),
    /** Null: the model's own default, left out of the request. */
    temperature: numeric('temperature', { precision: 3, scale: 2, mode: 'number' }),
    maxTokens: integer('max_tokens').notNull().default(2000),
    /** Tool ids of `@superbaileys/bot-engine` TOOL_IDS the agent may use (18-ai-tools door 1). */
    tools: toolId('tools').array().notNull().default(sql`'{}'::text[]`),
    /** Tools forced off; one in neither list follows the installation's default (AD-120). */
    toolsOff: toolId('tools_off').array().notNull().default(sql`'{}'::text[]`),
    /** Custom field keys (and `nome`) and tag ids the CRM tools may read and change (criterion 13a). */
    crm: jsonb('crm')
      /** `dealFields`: absent before 87-bot-deal-fields; `$owner`, `$closeOn` or a deal field's key. */
      .$type<{ fields: string[]; tags: string[]; dealFields?: string[] | undefined }>()
      .notNull()
      .default({ fields: [], tags: [] }),
    /** "Read images": customers' photos go to the connection's provider (76-ai-vision door 1). */
    readImages: boolean('read_images').notNull().default(false),
    /** "Check before answering": a second reading of risky answers (114-check-before-answer door 1). */
    checkReplies: boolean('check_replies').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('ai_agents_name_key').on(t.companyId, t.name),
    uniqueIndex('ai_agents_id_tenant_key').on(t.id, t.agencyId, t.companyId),
    index('ai_agents_connection_idx').on(t.connectionId),
  ],
);

/**
 * Audio transcription of a company (27-audio-transcription door 1, AD-046): one row per company,
 * composite FKs to the company and the agency's connection in `0028_transcription_rls.sql`.
 */
export const aiTranscription = pgTable(
  'ai_transcription',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    connectionId: uuid('connection_id').notNull(),
    model: text('model').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('ai_transcription_company_key').on(t.companyId),
    index('ai_transcription_connection_idx').on(t.connectionId),
  ],
);

/** One row per model call (13-ai-agents criterion 25); metering only, never billing. */
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    agentId: uuid('agent_id'),
    connectionId: uuid('connection_id'),
    source: text('source').notNull(),
    model: text('model').notNull(),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    durationMs: integer('duration_ms').notNull().default(0),
    outcome: text('outcome').notNull(),
    /** The bot run of a `bot` call (16-ai-step door 5): 60 calls per run, discarded included. */
    botRunId: uuid('bot_run_id'),
    /** Seconds of audio a `transcribe` call sent (27-audio-transcription door 3). */
    audioSeconds: integer('audio_seconds').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index('ai_usage_budget_idx').on(t.companyId, t.connectionId, t.createdAt),
    index('ai_usage_bot_run_idx').on(t.botRunId),
  ],
);

// Tools and skills of AI agents (18-ai-tools door 1, AD-038). RLS, composite FKs and grants live
// in the hand-written migration `0021_ai_tools_rls.sql`.

/** A company's skill library: instructions an agent loads on demand (criterion 21). */
export const aiSkills = pgTable(
  'ai_skills',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    name: text('name').notNull(),
    when: text('when').notNull(),
    content: text('content').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('ai_skills_name_key').on(t.companyId, t.name),
    uniqueIndex('ai_skills_id_tenant_key').on(t.id, t.agencyId, t.companyId),
  ],
);

/** Saved answers of a company, inserted with `/` (57-inbox-replies door 1). */
export const quickReplies = pgTable(
  'quick_replies',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    shortcut: text('shortcut').notNull(),
    text: text('text').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('quick_replies_shortcut_key').on(t.companyId, sql`lower(${t.shortcut})`)],
);

/** Queues or departments of a company (58-inbox-queues door 1). */
export const queues = pgTable(
  'queues',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    name: text('name').notNull(),
    /** Round-robin: free conversations go to available members by turns. */
    autoAssign: boolean('auto_assign').notNull().default(false),
    /** Open conversations a person may have in the company and still receive (criterion 10). */
    maxOpen: integer('max_open').notNull().default(20),
    /** The flow that answers who is in it (75-queue-bot); composite FK in the migration. */
    botAgentId: uuid('bot_agent_id'),
    botLinkedAt: timestamp('bot_linked_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('queues_name_key').on(t.companyId, sql`lower(${t.name})`),
    uniqueIndex('queues_id_tenant_key').on(t.id, t.agencyId, t.companyId),
  ],
);

/** Who works in a queue; `last_assigned_at` is the round-robin's memory (criterion 11). */
export const queueMembers = pgTable(
  'queue_members',
  {
    queueId: uuid('queue_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    lastAssignedAt: timestamp('last_assigned_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.queueId, t.userId] }),
    index('queue_members_user_idx').on(t.userId),
  ],
);

/** Skills published by the super-admin for every agency (criterion 28); no tenant. */
export const aiGlobalSkills = pgTable(
  'ai_global_skills',
  {
    id: id(),
    name: text('name').notNull(),
    when: text('when').notNull(),
    content: text('content').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('ai_global_skills_name_key').on(t.name)],
);

/** Skills an agent ticked: exactly one of a company skill or a global skill (criterion 23). */
export const aiAgentSkills = pgTable(
  'ai_agent_skills',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    agentId: uuid('agent_id').notNull(),
    skillId: uuid('skill_id'),
    globalSkillId: uuid('global_skill_id').references(() => aiGlobalSkills.id, {
      onDelete: 'cascade',
    }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('ai_agent_skills_skill_key').on(t.agentId, t.skillId),
    uniqueIndex('ai_agent_skills_global_key').on(t.agentId, t.globalSkillId),
    index('ai_agent_skills_skill_idx').on(t.skillId),
    index('ai_agent_skills_global_idx').on(t.globalSkillId),
  ],
);

/** A tool of an MCP server as discovered (35-mcp-servers criteria 5, 11). */
export interface McpToolRow {
  name: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
  unusable?: 'schema';
}

const mcpColumns = () => ({
  name: text('name').notNull(),
  url: text('url').notNull(),
  /** AES-256-GCM (door 2): HKDF info `mcp_servers/v1`, AAD `<table>:<id>:headers`, JSON `[{name, value}]`. */
  headers: bytea('headers'),
  /** Header names and the last 4 characters of each value: the only parts that leave the server. */
  headerNames: text('header_names').array().notNull().default(sql`'{}'::text[]`),
  headerHints: text('header_hints').array().notNull().default(sql`'{}'::text[]`),
  tools: jsonb('tools').$type<McpToolRow[]>().notNull().default([]),
  toolsAt: timestamp('tools_at', { withTimezone: true }),
  /** `ok`, `never` or a failure code (criterion 8); null = never discovered. */
  status: text('status'),
  statusAt: timestamp('status_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Remote MCP servers of a company (35-mcp-servers door 1). */
export const mcpServers = pgTable(
  'mcp_servers',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    ...mcpColumns(),
  },
  (t) => [
    uniqueIndex('mcp_servers_name_key').on(t.companyId, sql`lower(${t.name})`),
    uniqueIndex('mcp_servers_id_tenant_key').on(t.id, t.agencyId, t.companyId),
  ],
);

/** MCP servers published by the super-admin (criterion 23); no tenant, the runtime role reads. */
export const aiGlobalMcpServers = pgTable(
  'ai_global_mcp_servers',
  {
    id: id(),
    ...mcpColumns(),
    /** Calls per company per UTC day (criterion 24a); 0 blocks. */
    dailyPerCompany: integer('daily_per_company').notNull().default(200),
  },
  (t) => [uniqueIndex('ai_global_mcp_servers_name_key').on(sql`lower(${t.name})`)],
);

/** MCP tools an agent may call: exactly one of a company or a global server (criterion 12). */
export const aiAgentMcpTools = pgTable(
  'ai_agent_mcp_tools',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    agentId: uuid('agent_id').notNull(),
    serverId: uuid('server_id'),
    globalServerId: uuid('global_server_id').references(() => aiGlobalMcpServers.id, {
      onDelete: 'cascade',
    }),
    tool: text('tool').notNull(),
    /** When a write runs in a planned turn (56-bot-reevaluate): `now` or `after_send`. */
    runMode: text('run_mode').notNull().default('after_send'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('ai_agent_mcp_tools_server_key').on(t.agentId, t.serverId, t.tool),
    uniqueIndex('ai_agent_mcp_tools_global_key').on(t.agentId, t.globalServerId, t.tool),
    index('ai_agent_mcp_tools_server_idx').on(t.serverId),
    index('ai_agent_mcp_tools_global_idx').on(t.globalServerId),
  ],
);

/** What an agency hid. Read and written only by the version before; a trigger brings it to `workspaceAiHidden`. */
export const agencyAiHidden = pgTable(
  'agency_ai_hidden',
  {
    agencyId: uuid('agency_id')
      .notNull()
      .references(() => agencies.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    /** The id of a server or a skill, or of a tool. */
    ref: toolId('ref').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.agencyId, t.kind, t.ref] })],
);

/** Global items a workspace hid from its agents (118-workspaces-only): `mcp`, `skill` or `tool`. */
export const workspaceAiHidden = pgTable(
  'workspace_ai_hidden',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    /** The id of a server or a skill, or of a tool. */
    ref: toolId('ref').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.kind, t.ref] })],
);

/** The instance's AI settings, one row `id = 1` (criteria 28-36); written by the super-admin only. */
export const aiSettings = pgTable('ai_settings', {
  id: integer('id').primaryKey(),
  /** Default tools that are off for an agent that does not say otherwise (AD-120). */
  disabledTools: toolId('disabled_tools').array().notNull().default(sql`'{}'::text[]`),
  /** CRM tools that are on for an agent that does not say otherwise. */
  crmTools: toolId('crm_tools').array().notNull().default(sql`'{}'::text[]`),
  /** `tavily` or `searxng`; null = no web search. */
  searchProvider: text('search_provider'),
  searchUrl: text('search_url'),
  /** AES-256-GCM (door 3): HKDF info `ai_settings/v1`, AAD `ai_settings:search_key`. */
  searchKey: bytea('search_key'),
  searchKeyHint: text('search_key_hint'),
  searchDailyPerCompany: integer('search_daily_per_company').notNull().default(20),
  searchMonthlyInstance: integer('search_monthly_instance').notNull().default(1000),
  updatedAt: updatedAt(),
});

/** The installation's own settings, one row `id = 1` (91-operation-mode); written on the owner connection only. */
export const instanceSettings = pgTable('instance_settings', {
  id: integer('id').primaryKey(),
  /** `individual`, `business` or `agencies` (AD-111). */
  mode: text('mode').notNull().default('agencies'),
  /** One of `CURRENCIES` (AD-121); every stored amount is in it, in hundredths. */
  currency: text('currency').notNull().default('BRL'),
  /** The brand of the platform: what shows where a workspace sets none (118-workspaces-only). */
  branding: jsonb('branding').notNull().default(sql`'{}'::jsonb`),
  updatedAt: updatedAt(),
});

// Knowledge base of AI agents (36-knowledge-base door 1, AD-053). RLS, composite FKs and CHECKs
// live in the hand-written migration `0036_knowledge_base_rls.sql`.

const tsvector = customType<{ data: string; driverData: string }>({ dataType: () => 'tsvector' });

/** A company's document: pasted text, a PDF's text or a public page's text (criteria 2, 16, 19). */
export const kbDocuments = pgTable(
  'kb_documents',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    title: text('title').notNull(),
    /** `text`, `pdf` or `page`. */
    source: text('source').notNull(),
    fileName: text('file_name'),
    url: text('url'),
    content: text('content').notNull(),
    chars: integer('chars').notNull(),
    chunks: integer('chunks').notNull(),
    /** The content was cut at the per-document limit (criterion 18). */
    truncated: boolean('truncated').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('kb_documents_title_key').on(t.companyId, sql`lower(${t.title})`),
    uniqueIndex('kb_documents_id_tenant_key').on(t.id, t.agencyId, t.companyId),
    index('kb_documents_company_idx').on(t.companyId),
  ],
);

/**
 * What an "Apply" of the bot builder stored (50-bot-builder door 1): enough to undo it. RLS and
 * the composite FK live in the hand-written end of `0041_bot_builder.sql`.
 */
export const botBuilderApplies = pgTable(
  'bot_builder_applies',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    summary: text('summary').notNull().default(''),
    /** `BuilderApplyItem[]` of `builder.ts`. */
    items: jsonb('items').notNull(),
    createdAt: createdAt(),
    undoneAt: timestamp('undone_at', { withTimezone: true }),
  },
  (t) => [index('bot_builder_applies_company_idx').on(t.companyId, t.createdAt)],
);

/** A searchable passage of a document (criterion 5); `tsv` from `searchForm` (criterion 9). */
export const kbChunks = pgTable(
  'kb_chunks',
  {
    id: id(),
    agencyId: uuid('agency_id').notNull(),
    companyId: uuid('company_id').notNull(),
    documentId: uuid('document_id').notNull(),
    position: integer('position').notNull(),
    text: text('text').notNull(),
    tsv: tsvector('tsv').notNull(),
  },
  (t) => [
    uniqueIndex('kb_chunks_position_key').on(t.documentId, t.position),
    index('kb_chunks_company_idx').on(t.companyId),
    index('kb_chunks_tsv_idx').using('gin', t.tsv),
  ],
);
