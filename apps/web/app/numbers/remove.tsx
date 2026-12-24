'use client';

import { Bone, Bones, boneWidth, Skeleton } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import { phoneLabel } from '../../lib/crm';
import { errorText } from '../../lib/format';
import { type NumberRemovalPreview, removedLines, stoppedLines } from '../../lib/number-removal';
import { isWord } from '../../lib/privacy';
import type { NumberItem } from '../../lib/types';
import { useT } from '../i18n';
import { FieldBones } from '../skeletons';
import { ErrorLine, Modal } from '../ui';

/** "Remove WhatsApp number" (126-remove-number criterion 14): what goes, what stops, and the word that confirms. */
export function RemoveNumberDialog({
  number,
  onClose,
  onRemoved,
}: {
  number: NumberItem;
  onClose: () => void;
  onRemoved: () => Promise<void>;
}) {
  const tr = useT();
  const [preview, setPreview] = useState<NumberRemovalPreview | null>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const path = `/numbers/${number.id}/removal`;
  const load = useCallback(async () => {
    try {
      setPreview(await api<NumberRemovalPreview>(path));
    } catch (err) {
      setError(errorText(tr, err instanceof ApiError ? err.code : undefined));
    }
  }, [path, tr]);
  useEffect(() => {
    void load();
  }, [load]);

  const word = tr('numbers.removeWord');
  const ready = preview !== null && isWord(typed, word) && !busy;

  async function remove(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await api(path, { method: 'POST', body: { label: preview.label, phone: preview.phone } });
      await onRemoved();
    } catch (err) {
      // the dialog shows the number as it is now, and asks again
      if (err instanceof ApiError && err.code === 'number_changed') await load();
      setTyped('');
      setError(errorText(tr, err instanceof ApiError ? err.code : undefined));
      setBusy(false);
    }
  }

  const title = tr('numbers.removeTitle', { label: preview?.label ?? number.label });
  const phone = preview ? preview.phone : number.phone;
  const gone = preview ? removedLines(tr, preview.counts) : [];
  const stops = preview ? stoppedLines(tr, preview.uses) : [];
  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="submit" form="remove-number" className="danger" disabled={!ready}>
            {busy ? tr('numbers.removing') : tr('numbers.removeNumber')}
          </button>
          <button type="button" onClick={onClose} disabled={busy}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <div className="erase-form">
        {phone && <p className="muted">{phoneLabel(tr, phone)}</p>}
        {!preview && !error && (
          <Skeleton label={tr('numbers.counting')}>
            <div className="erase-form">
              <Bone w="45%" />
              <ul>
                <Bones n={3}>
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
          <form id="remove-number" className="erase-form" onSubmit={remove}>
            {gone.length > 0 ? (
              <>
                <p>{tr('numbers.willBeDeleted')}</p>
                <ul>
                  {gone.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>{tr('numbers.nothingSaved')}</p>
            )}
            {stops.length > 0 && (
              <>
                <p>{tr('numbers.willStop')}</p>
                <ul>
                  {stops.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </>
            )}
            <p>
              {tr('numbers.contactsStay')} <strong>{tr('privacy.cantBeUndone')}</strong>
            </p>
            {preview.phone && number.status !== 'connected' && <p>{tr('numbers.offlineDevice')}</p>}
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
      </div>
      <ErrorLine error={error} />
    </Modal>
  );
}
