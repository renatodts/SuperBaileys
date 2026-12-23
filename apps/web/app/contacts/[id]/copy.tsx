'use client';

import { useToast } from '@superbaileys/ui';
import { useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { privacyErrorText } from '../../../lib/privacy';
import { useT } from '../../i18n';

/** "Download data" (93-privacy criterion 14): the browser downloads it by itself, however large it is. */
export function useContactCopy(contactId: string) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const setError = useToast('error');

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const path = `/contacts/${contactId}/copy`;
      const { ticket } = await api<{ ticket: string }>(path, { method: 'POST', body: {} });
      const a = document.createElement('a');
      a.href = `/api${path}?ticket=${ticket}`;
      a.download = '';
      a.click();
    } catch (err) {
      setError(privacyErrorText(tr, err instanceof ApiError ? err.code : undefined));
    } finally {
      setBusy(false);
    }
  }

  return { busy, download };
}
