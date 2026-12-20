/**
 * "Marcar como lida" in the panel (07-read-receipts). The api decides who may mark on WhatsApp;
 * the panel only decides when the conversation counts as read: open on screen, tab visible.
 */

/** The checkbox shows only to the person the open conversation is assigned to (criterion 15). */
export function showMarkReadBox(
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

export const MARK_READ_LABEL = 'Marcar como lida';
export const MARK_READ_SAVE_ERROR = 'Não foi possível salvar. Tente de novo.';

/**
 * After a failed `/read`, live refreshes (the api's own event among them) do not call it again
 * for this long; opening, the tab turning visible and checking the box still do (criterion 16a).
 */
export const READ_RETRY_PAUSE_MS = 5_000;
