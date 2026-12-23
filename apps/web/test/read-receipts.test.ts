import { describe, expect, it } from 'vitest';
import { markReadApplies, markReadLabel, shouldCallRead } from '../lib/read-receipts';
import { pt } from './tr';

describe('"Marcar como lida" in the panel (07-read-receipts)', () => {
  const me = 'u1';
  it('applies only to the owner of an open conversation; elsewhere the switch carries the hint (criteria 14, 15)', () => {
    expect(markReadApplies({ status: 'open', owner: { type: 'user', id: me } }, me)).toBe(true);
    expect(markReadApplies({ status: 'open', owner: { type: 'user', id: 'u2' } }, me)).toBe(false);
    expect(markReadApplies({ status: 'waiting', owner: { type: 'none', id: null } }, me)).toBe(
      false,
    );
    expect(markReadApplies({ status: 'open', owner: { type: 'bot', id: null } }, me)).toBe(false);
    expect(markReadApplies({ status: 'resolved', owner: { type: 'none', id: null } }, me)).toBe(
      false,
    );
    expect(markReadLabel(pt)).toBe('Marcar como lida no WhatsApp');
  });

  it('calls /read only with the tab visible and something unread (criterion 16)', () => {
    expect(shouldCallRead({ visible: true, unreadCount: 1, whatsappUnread: 0 })).toBe(true);
    expect(shouldCallRead({ visible: true, unreadCount: 0, whatsappUnread: 2 })).toBe(true);
    expect(shouldCallRead({ visible: true, unreadCount: 0, whatsappUnread: 0 })).toBe(false);
    expect(shouldCallRead({ visible: false, unreadCount: 3, whatsappUnread: 3 })).toBe(false);
  });
});
