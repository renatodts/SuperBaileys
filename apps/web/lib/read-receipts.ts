/**
 * "Mark as read" in the panel (07-read-receipts), switched in My profile. The api decides who may mark on WhatsApp;
 * the panel only decides when the conversation counts as read: open on screen, tab visible.
 */

/** Whether to call `POST /conversations/:id/read` now (criterion 16). */
export function shouldCallRead(o: {
  visible: boolean;
  unreadCount: number;
  whatsappUnread: number;
}): boolean {
  return o.visible && (o.unreadCount > 0 || o.whatsappUnread > 0);
}

/**
 * After a failed `/read`, live refreshes (the api's own event among them) do not call it again
 * for this long; opening and the tab turning visible still do (criterion 16a).
 */
export const READ_RETRY_PAUSE_MS = 5_000;
