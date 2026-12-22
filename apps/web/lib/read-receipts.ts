import type { Translate } from './i18n';
/**
 * "Marcar como lida" in the panel (07-read-receipts). The api decides who may mark on WhatsApp;
 * the panel only decides when the conversation counts as read: open on screen, tab visible.
 */

/**
 * Whether the open conversation is assigned to the viewer, so the switch acts on it (criterion
 * 15). It shows everywhere; where this is false it carries `MARK_READ_HINT`.
 */
export function markReadApplies(
  detail: { status: string; owner: { type: string; id: string | null } },
  userId: string,
): boolean {
  return detail.status === 'open' && detail.owner.type === 'user' && detail.owner.id === userId;
}

/** Whether to call `POST /conversations/:id/read` now (criterion 16). */
export function shouldCallRead(o: {
  visible: boolean;
  unreadCount: number;
  whatsappUnread: number;
}): boolean {
  return o.visible && (o.unreadCount > 0 || o.whatsappUnread > 0);
}

export const markReadLabel = (tr: Translate) => tr('inbox.markAsRead');
/** Beside the switch on a conversation the viewer is not handling. */
export const markReadHint = (tr: Translate) => tr('inbox.appliesToTheConversationsYouHandle');
/** The same hint inside the label of the phone menu item, where a tooltip never shows. */
export const markReadLabelElsewhere = (tr: Translate) => tr('inbox.markAsReadInTheConversations');
export const markReadSaveError = (tr: Translate) => tr('common.couldntSaveTryAgain');

/**
 * After a failed `/read`, live refreshes (the api's own event among them) do not call it again
 * for this long; opening, the tab turning visible and checking the box still do (criterion 16a).
 */
export const READ_RETRY_PAUSE_MS = 5_000;
