'use client';

import { useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { privacyErrorText } from '../../../lib/privacy';
import { useT } from '../../i18n';
import { ErrorLine } from '../../ui';

/** "Download data" (93-privacy criterion 14): the browser downloads it by itself, however large it is. */
export function CopyContact({ contactId }: { contactId: string }) {
  const tr = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <>
      <button type="button" disabled={busy} onClick={() => void download()}>
        {busy ? tr('privacy.downloading') : tr('privacy.downloadData')}
      </button>
      <ErrorLine error={error} />
    </>
  );
}
