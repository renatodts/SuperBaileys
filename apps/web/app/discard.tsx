'use client';

import { useT } from './i18n';
import { Modal } from './ui';

/** Asks before closing a dialog with something typed and not saved. */
export function DiscardDialog({
  text,
  onDiscard,
  onKeep,
}: {
  text: string;
  onDiscard: () => void;
  onKeep: () => void;
}) {
  const tr = useT();
  return (
    <Modal
      label={tr('contacts.discardTheChanges')}
      title={tr('contacts.discardTheChanges')}
      size="small"
      onClose={onKeep}
      footer={
        <>
          <button type="button" className="danger" onClick={onDiscard}>
            {tr('contacts.discard')}
          </button>
          <button type="button" onClick={onKeep}>
            {tr('contacts.keepEditing')}
          </button>
        </>
      }
    >
      <p>{text}</p>
    </Modal>
  );
}
