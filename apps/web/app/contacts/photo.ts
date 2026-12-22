import { useEffect } from 'react';
import { api } from '../../lib/client';

/** Address of a contact's stored WhatsApp photo; the version changes with the picture. */
export const photoSrc = (c: { id: string; photo?: string | null } | null | undefined) =>
  c?.photo ? `/api/contacts/${c.id}/photo?v=${c.photo}` : null;

/**
 * Asks WhatsApp for the photo when a contact is opened (61-crm-tools criterion 13). The api asks
 * at most once a day and a realtime event brings the new picture; a failure shows nothing.
 */
export function usePhotoCheck(contactId: string | null | undefined) {
  useEffect(() => {
    if (!contactId) return;
    api(`/contacts/${contactId}/photo`, { method: 'POST' }).catch(() => undefined);
  }, [contactId]);
}
