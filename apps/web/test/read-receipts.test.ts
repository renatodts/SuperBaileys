import { describe, expect, it } from 'vitest';
import { shouldCallRead } from '../lib/read-receipts';

describe('"Mark as read" in the panel (07-read-receipts)', () => {
  it('calls /read only with the tab visible and something unread (criterion 16)', () => {
    expect(shouldCallRead({ visible: true, unreadCount: 1, whatsappUnread: 0 })).toBe(true);
    expect(shouldCallRead({ visible: true, unreadCount: 0, whatsappUnread: 2 })).toBe(true);
    expect(shouldCallRead({ visible: true, unreadCount: 0, whatsappUnread: 0 })).toBe(false);
    expect(shouldCallRead({ visible: false, unreadCount: 3, whatsappUnread: 3 })).toBe(false);
  });
});
