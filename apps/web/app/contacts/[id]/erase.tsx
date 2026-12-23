'use client';

import { Bone, Bones, boneWidth, Skeleton } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { contactName, phoneLabel } from '../../../lib/crm';
import { type ErasurePreview, erasedLines, erasureNotes, isWord } from '../../../lib/privacy';
import { useT } from '../../i18n';
import { FieldBones } from '../../skeletons';
import { ErrorLine, Modal } from '../../ui';
import { errorOf } from '../tags';

/** "Erase data" on the contact's page (93-privacy criteria 1, 2): what goes, and the word that confirms. */
export function EraseContact({ contactId }: { contactId: string }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="danger" onClick={() => setOpen(true)}>
        {tr('privacy.eraseData')}
      </button>
      {open && <EraseDialog contactId={contactId} onClose={() => setOpen(false)} />}
    </>
  );
}

function EraseDialog({ contactId, onClose }: { contactId: string; onClose: () => void }) {
  const tr = useT();
  const [preview, setPreview] = useState<ErasurePreview | null>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setPreview(await api<ErasurePreview>(`/contacts/${contactId}/erasure`));
    } catch (err) {
      setError(errorOf(tr, err));
    }
  }, [contactId, tr]);
  useEffect(() => {
    void load();
  }, [load]);

  const word = tr('privacy.word');
  const ready = preview !== null && isWord(typed, word) && !busy;

  async function erase(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/contacts/${contactId}/erasure`, {
        method: 'POST',
        body: { name: preview.name, phone: preview.phone },
      });
      window.location.href = '/contacts';
    } catch (err) {
      // the dialog shows who it is now, and asks again
      if (err instanceof ApiError && err.code === 'contact_changed') await load();
      setTyped('');
      setError(errorOf(tr, err));
      setBusy(false);
    }
  }

  const title = preview
    ? tr('privacy.eraseTitle', {
        name: preview.name?.trim() ? contactName(tr, preview.name) : phoneLabel(tr, preview.phone),
      })
    : tr('privacy.eraseData');
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="submit" form="erase-contact" className="danger" disabled={!ready}>
            {busy ? tr('privacy.erasing') : tr('privacy.eraseData')}
          </button>
          <button type="button" onClick={onClose} disabled={busy}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      {!preview && !error && (
        <Skeleton label={tr('privacy.counting')}>
          <div className="erase-form">
            <Bone w="45%" />
            <ul>
              <Bones n={5}>
                {(i) => (
                  <li>
                    <Bone w={boneWidth(i)} />
                  </li>
                )}
              </Bones>
            </ul>
            <Bone w="80%" />
            <FieldBones n={1} />
          </div>
        </Skeleton>
      )}
      {preview && (
        <form id="erase-contact" className="erase-form" onSubmit={erase}>
          <p>{tr('privacy.willBeErased')}</p>
          <ul>
            {erasedLines(tr, preview.counts).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {erasureNotes(tr, preview.counts).map((line) => (
            <p key={line}>{line}</p>
          ))}
          <p>
            {tr('privacy.keepCopy')} <strong>{tr('privacy.cantBeUndone')}</strong>
          </p>
          <label>
            {tr('privacy.typeWord', { word })}
            <input
              value={typed}
              maxLength={20}
              autoComplete="off"
              onChange={(e) => setTyped(e.target.value)}
            />
          </label>
        </form>
      )}
      <ErrorLine error={error} />
    </Modal>
  );
}
