'use client';

import { Bone, Bones, boneWidth, Fields, Skeleton } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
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
  const [failed, setFailed] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const path = `/numbers/${number.id}/removal`;
  const load = useCallback(async () => {
    setError(null);
    try {
      setPreview(await api<NumberRemovalPreview>(path));
    } catch (err) {
      setError(errorText(tr, err instanceof ApiError ? err.code : undefined));
    }
  }, [path, tr]);
  useEffect(() => {
    void load();
  }, [load]);

  // after a refusal: the word is asked again (a phone's keyboard would cover the error)
  useEffect(() => {
    if (failed > 0 && window.matchMedia('(hover: hover)').matches) input.current?.focus();
  }, [failed]);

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
      setFailed((n) => n + 1);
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
            {tr('numbers.removeNumber')}
          </button>
          <button type="button" onClick={onClose} disabled={busy}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <div className="erase-form number-removal">
        {phone && <p className="muted">{phoneLabel(tr, phone)}</p>}
        {!preview && !error && (
          <Skeleton label={tr('numbers.counting')}>
            <div className="erase-form number-removal">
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
          <form id="remove-number" className="erase-form number-removal" onSubmit={remove}>
            {gone.length > 0 ? (
              <Part title={tr('numbers.willBeDeleted')} lines={gone} />
            ) : (
              <p>{tr('numbers.nothingSaved')}</p>
            )}
            {stops.length > 0 && <Part title={tr('numbers.willStop')} lines={stops} />}
            <p>{tr('numbers.contactsStay')}</p>
            {preview.phone && number.status !== 'connected' && <p>{tr('numbers.offlineDevice')}</p>}
            <p>
              <strong>{tr('privacy.cantBeUndone')}</strong>
            </p>
            <Fields>
              <label>
                {tr('privacy.typeWord', { word })}
                <input
                  ref={input}
                  value={typed}
                  maxLength={20}
                  autoComplete="off"
                  onChange={(e) => setTyped(e.target.value)}
                />
              </label>
            </Fields>
          </form>
        )}
      </div>
      <ErrorLine error={error} />
      {!preview && error && (
        <button type="button" onClick={() => void load()}>
          {tr('common.tryAgain')}
        </button>
      )}
    </Modal>
  );
}

function Part({ title, lines }: { title: string; lines: string[] }) {
  return (
    <section>
      <strong>{title}</strong>
      <ul>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}
