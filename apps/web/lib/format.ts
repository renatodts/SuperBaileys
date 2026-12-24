import { endText } from './bots';
import { phoneLabel } from './crm';
import { dayMonthText, timeText } from './dates';
import { dealEventText } from './deal-step';
import type { Translate } from './i18n';
import { decimalMark } from './i18n/numbers';
import { storedHttpFailure, storedToolName } from './server-text';
import type { InboxView, TimelineItem } from './types';

// Panel wording in Portuguese (03-inbox). Pure functions, covered by test/format.test.ts.

export const views = (tr: Translate): { id: InboxView; label: string }[] => [
  { id: 'mine', label: tr('chat.mine') },
  { id: 'waiting', label: tr('common.waiting') },
  { id: 'all', label: tr('chat.all') },
  { id: 'resolved', label: tr('chat.resolved') },
  { id: 'groups', label: tr('chat.groups') },
];

export const statusLabels = (tr: Translate): Record<string, string> => ({
  waiting: tr('common.waiting'),
  open: tr('chat.inService'),
  resolved: tr('chat.resolved2'),
});

/** Number session status in Portuguese (criterion 32). */
export const numberStatuses = (tr: Translate): Record<string, string> => ({
  idle: tr('chat.stopped'),
  qr: tr('chat.waitingForQr'),
  pairing_code: tr('chat.waitingForCode'),
  connecting: tr('chat.connecting'),
  connected: tr('chat.connected'),
  reconnecting: tr('chat.reconnecting'),
  disconnected: tr('chat.disconnected'),
  logged_out: tr('chat.loggedOut'),
  forbidden: tr('chat.blockedByWhatsapp'),
  qr_expired: tr('chat.qrExpired'),
});

export const numberStatusLabel = (tr: Translate, s: string) => numberStatuses(tr)[s] ?? s;

const botName = (tr: Translate, n: string | undefined) =>
  n ? tr('chat.botN', { n }) : tr('common.bot');

/** The history line of a conversation event (criterion 28). */
export function eventText(tr: Translate, e: TimelineItem['event']): string {
  const actor = e?.actorName ?? tr('chat.someone');
  switch (e?.event) {
    case 'take':
      return tr('chat.actorTookTheConversation', { actor });
    case 'transfer':
      return tr('chat.actorTransferredItToTargetname', {
        actor,
        targetName: e.targetName ?? tr('chat.anotherAttendant'),
      });
    case 'release':
      return tr('chat.actorReturnedItToWaiting', { actor });
    // 58-inbox-queues criteria 5, 16, 20
    case 'department':
      return tr('chat.actorTransferredItToTheDepartment', {
        actor,
        departmentName: e.departmentName ?? '',
      });
    case 'assign':
      return tr('chat.targetnameReceivedTheConversationFromThe', {
        targetName: e.targetName ?? tr('chat.someone'),
        departmentName: e.departmentName ?? '',
      });
    case 'unattended':
      return tr('chat.targetnameDidntOpenTheConversationSo', {
        targetName: e.targetName ?? tr('chat.thePerson'),
      });
    // 60-contact-merge criterion 11
    case 'join':
      return e.targetName
        ? tr('chat.actorJoinedAnotherConversationOfThis', { actor, targetName: e.targetName })
        : tr('chat.actorJoinedAnotherConversationOfThis2', { actor });
    // 61-crm-tools criterion 3
    case 'start':
      return tr('chat.actorStartedTheConversation', { actor });
    case 'resolve':
      return tr('chat.actorResolvedTheConversation', { actor });
    // 12-bot-resolve criterion 16
    case 'bot_on':
      return tr('chat.actorTurnedTheBotOnIn', { actor });
    case 'bot_off':
      return tr('chat.actorTurnedTheBotOffIn', { actor });
    // 11-bot criterion 31
    case 'bot_start':
      return e.departmentName
        ? tr('chat.botStartedInDepartment', {
            botName: botName(tr, e.agentName),
            department: e.departmentName,
          })
        : tr('chat.botnameStartedAnswering', { botName: botName(tr, e.agentName) });
    // 51-http-integrations criterion 26
    case 'bot_webhook':
      return tr('chat.flowStartedByTheWebhookWebhook', { webhook: e.webhook ?? '' });
    case 'bot_end':
      return tr('chat.botnameLeftEndreason', {
        botName: botName(tr, e.agentName),
        endreason: endText(tr, String(e.reason), e) ?? tr('chat.leftTheConversation'),
      });
    // 16-ai-step criteria 24, 28
    case 'bot_route':
      return e.route === 'sem_decisao'
        ? tr('chat.botnameAiAiagentnameReachedNoDecision', {
            botName: botName(tr, e.agentName),
            aiAgentName: e.aiAgentName ?? '',
          })
        : tr('chat.botnameAiAiagentnameChoseTheRoute', {
            botName: botName(tr, e.agentName),
            aiAgentName: e.aiAgentName ?? '',
            route: e.route ?? '',
          });
    case 'bot_bridge':
      return tr('chat.botnameMovedOnToTheFlow', {
        botName: botName(tr, e.agentName),
        to: e.to ?? '',
      });
    // 18-ai-tools criterion 11
    case 'bot_tools':
      return tr('chat.botAiagentnameUsedTools', {
        aiAgentName: e.aiAgentName ?? '',
        tools: (e.tools ?? []).map((t) => storedToolName(tr, t)).join(', '),
      });
    // 51-http-integrations criterion 18
    case 'bot_http':
      return tr('chat.httpRequestToSiteError', {
        site: e.site ?? '',
        error: e.error ? storedHttpFailure(tr, e.error) : (e.status ?? ''),
      });
    // 57-flow-deal-step criterion 12
    case 'bot_deal':
      return `${botName(tr, e.agentName)} ${dealEventText(tr, e)}`;
    default:
      return tr('chat.conversationUpdated');
  }
}

function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** What a timeline bubble shows for a message kind without its text (criterion 15). */
export function kindLabel(
  tr: Translate,
  m: {
    kind: string;
    media?: { seconds?: number; fileName?: string } | null;
    special?: { type: string } | null;
  },
): string | null {
  // its card says that only the phone shows it
  if (m.special?.type === 'phone_only') return null;
  switch (m.kind) {
    case 'text':
    case 'note':
    case 'event':
      return null;
    case 'image':
      return tr('chat.image');
    case 'video':
      return tr('chat.video');
    case 'audio':
      return m.media?.seconds !== undefined
        ? tr('chat.audioDuration', { duration: duration(m.media.seconds) })
        : tr('chat.audio');
    case 'document':
      return m.media?.fileName
        ? tr('chat.documentFilename', { fileName: m.media.fileName })
        : tr('chat.document');
    case 'sticker':
      return tr('chat.sticker');
    case 'location':
      return tr('chat.location');
    case 'contact':
      return tr('chat.contact');
    default:
      return tr('chat.unsupportedMessage');
  }
}

export const deliveryLabels = (tr: Translate): Record<string, string> => ({
  pending: tr('chat.sending'),
  sent: tr('chat.sent'),
  delivered: tr('chat.delivered'),
  read: tr('chat.read'),
  failed: tr('chat.failed'),
});

/** Failure reasons of a planned bot message the bot stopped (43-bot-typing criterion 14). */
export const BOT_STOPPED_REASONS = new Set(['bot_cancelled', 'bot_expired', 'bot_reevaluated']);

/** A planned AI reply struck because the customer wrote first (56-bot-reevaluate criterion 14). */
export const REEVALUATED = 'bot_reevaluated';

/** The line under a planned bot message that never left. */
export const botStoppedText = (tr: Translate, reason: string) =>
  reason === REEVALUATED
    ? tr('chat.reconsideredTheCustomerWroteBeforeIt')
    : tr('chat.notSentTheBotStoppedIn');

/**
 * The line under a planned bot message (43-bot-typing criterion 14): the wait counting down, then
 * "typing", then null once due (the usual pending label takes over; never a count below 0:00).
 */
export function botSayLabel(
  tr: Translate,
  say: { typingAt: string; dueAt: string },
  now: number,
): string | null {
  const typingAt = Date.parse(say.typingAt);
  const dueAt = Date.parse(say.dueAt);
  if (now >= dueAt) return null;
  if (now >= typingAt) return tr('chat.botTyping');
  const left = Math.max(1, Math.ceil((typingAt - now) / 1000));
  return tr('chat.botWaitingAnswersInFloorPadstart', {
    floor: Math.floor(left / 60),
    padStart: String(left % 60).padStart(2, '0'),
  });
}

/** Error codes from the api, as the panel says them. */
export function errorText(
  tr: Translate,
  code: string | undefined,
  ownerName?: string | null,
): string {
  switch (code) {
    case 'already_owned':
    case 'not_owner':
      return tr('chat.ownernameIsAlreadyHandlingThisConversation', {
        ownerName: ownerName ?? tr('chat.someoneElse'),
      });
    case 'no_recipient':
      return tr('chat.thisContactHasNoWhatsappNumber');
    case 'not_in_group':
      return tr('chat.thisNumberIsNoLongerIn');
    case 'admins_only':
      return tr('chat.onlyAdminsCanSendMessagesIn');
    case 'invalid_mentions':
      return tr('chat.someoneMentionedIsntInTheGroup');
    case 'invalid_poll':
      return tr('chat.writeTheQuestionAnd2To');
    case 'group_conversation':
      return tr('chat.inGroupsTheBotIsChosen');
    case 'invalid_group_bot':
      return tr('chat.checkTheGroupsBotUpTo');
    case 'invalid_agent':
      return tr('chat.thisFlowNoLongerExistsChoose');
    case 'not_on_demand':
      return tr('chat.thisFileIsNoLongerWaiting');
    case 'number_changed':
      return tr('numbers.numberChanged');
    case 'history_exhausted':
      return tr('chat.thereAreNoOlderMessagesOn');
    case 'history_unavailable':
      return tr('chat.earlierMessagesOfThisConversationCant');
    case 'not_connected':
      return tr('chat.theNumberIsDisconnectedConnectIt');
    case 'invalid_request':
      return tr('chat.theMessageNeedsBetween1And');
    case 'forbidden':
      return tr('common.youDontHavePermissionToDo');
    case 'invalid_assignee':
      return tr('chat.thisPersonDoesntServeThisWorkspace');
    case 'invalid_department':
      return tr('chat.thisDepartmentNoLongerExistsRefresh');
    case 'not_open':
      return tr('chat.theConversationIsntInService');
    case 'already_resolved':
      return tr('chat.theConversationIsAlreadyResolved');
    case 'unauthenticated':
      return tr('chat.yourSessionHasEndedSignIn');
    case 'too_large':
      return tr('chat.fileOver16Mb');
    case 'unsupported_type':
      return tr('chat.thisTypeOfFileCantBe');
    case 'unsupported_audio':
      return tr('chat.theAudioCouldntBeConvertedTry');
    case 'busy':
      return tr('chat.theServerIsBusyConvertingFiles');
    case 'unsupported_video':
      return tr('chat.theVideoCouldntBeConvertedIt');
    case 'unsupported_sticker':
      return tr('chat.theStickerCouldntBeMadeThe');
    case 'duplicate_client_message_id':
      return tr('chat.thisMessageHasAlreadyBeenSent');
    default:
      return tr('common.somethingWentWrongTryAgain');
  }
}

export function timeLabel(tr: Translate, iso: string, now = new Date()): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay ? timeText(tr, d) : dayMonthText(tr, d);
}

export const contactLabel = (tr: Translate, c: { name: string | null; phone: string | null }) =>
  c.name || (c.phone ? phoneLabel(tr, c.phone) : tr('chat.unnamedContact'));

/** A conversation's title: the contact, or the group's name (24-wa-groups criterion 5). */
export const conversationLabel = (
  tr: Translate,
  c: {
    contact: { name: string | null; phone: string | null } | null;
    group: { subject: string | null } | null;
  },
) =>
  c.group
    ? c.group.subject || tr('common.group')
    : c.contact
      ? contactLabel(tr, c.contact)
      : tr('common.conversation');

/** Upload cap shown and enforced in the composer (04-inbox-media criteria 15, 21). */
export const UPLOAD_MAX_BYTES = 16 * 1024 * 1024;

/** A file size as people read it: "820 KB", "1,2 MB" (criterion 14). */
export function fileSize(tr: Translate, bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return tr('chat.roundKb', { round: Math.round(bytes / 1024) });
  const mb = bytes / (1024 * 1024);
  return tr('chat.replaceMb', { replace: mb.toFixed(1).replace('.', decimalMark(tr.locale)) });
}

/** What a media bubble says instead of the file (criterion 8); null when the file shows. */
export function mediaStateText(tr: Translate, media: TimelineItem['media']): string | null {
  if (!media) return null;
  switch (media.status) {
    case 'stored':
      return null;
    case 'pending':
      return tr('chat.downloadingMedia');
    case 'too_large':
      return tr('chat.mediaUnavailableTheFileIsToo');
    case 'on_demand':
      return null;
    default:
      return tr('chat.mediaUnavailableSeeItOnThe');
  }
}

/**
 * The button of a file that is not here yet (59-inbox-media-v2 criterion 4), or null when it cannot
 * be asked for. The hint shows only after a failure.
 */
export function mediaFetchText(
  tr: Translate,
  media: TimelineItem['media'],
): { button: string; hint: string | null } | null {
  if (!media?.canFetch) return null;
  return media.status === 'failed'
    ? {
        button: tr('common.tryAgain'),
        hint: tr('chat.couldntDownloadKeepWhatsappOpenOn'),
      }
    : { button: tr('chat.download'), hint: null };
}

/** The newest message for "New messages": not what happened to the conversation, nor what `me` sent. */
export const newestOf = (items: TimelineItem[], me?: string): string | undefined =>
  items.findLast(
    (m) => m.kind !== 'event' && !(me && m.author.type === 'user' && m.author.id === me),
  )?.id;
