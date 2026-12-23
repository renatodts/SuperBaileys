'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { DiscardDialog } from './discard';
import { useT } from './i18n';
import { ErrorLine, Modal, MoreMenu } from './ui';

/** What a save that opens another page returns: it never ends, so nothing can be sent twice. */
export const leaving = () => new Promise<null>(() => {});

/**
 * A form that creates or edits something, in a dialog (95-ux-review criterion 10): the first field
 * has the focus (never on a phone, where it opens the keyboard), what fails is said over the
 * buttons, and closing with something typed asks first.
 */
export function FormDialog({
  title,
  size,
  saveLabel,
  savingLabel,
  apart,
  dirty = false,
  onSave,
  onClose,
  children,
}: {
  title: string;
  size?: 'normal' | 'wide';
  saveLabel?: string;
  savingLabel?: string;
  /** Removes something of what is being edited: in the menu beside the close button. */
  apart?: { label: string; run: () => Promise<string | null> } | false | null;
  /** Something changed by a button (a chip taken off, a row added), which fires no change event. */
  dirty?: boolean;
  /**
   * The text of what went wrong, or null; the caller closes the dialog after a save. A save that
   * opens another page returns `leaving()`, so the button stays off until that page is there.
   */
  onSave: () => Promise<string | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const tr = useT();
  const form = useRef<HTMLFormElement>(null);
  const typed = useRef(false);
  const [asking, setAsking] = useState(false);
  const running = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (window.matchMedia?.('(pointer: coarse)').matches) return;
    form.current
      ?.querySelector<HTMLElement>('input:not(:disabled), select:not(:disabled), textarea')
      ?.focus();
  }, []);

  function close() {
    if (saving) return;
    if (typed.current || dirty) setAsking(true);
    else onClose();
  }

  async function run(work: () => Promise<string | null>) {
    if (running.current) return;
    running.current = true;
    setSaving(true);
    setError(null);
    try {
      setError(await work());
    } finally {
      running.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal
      label={title}
      title={title}
      size={size}
      onClose={close}
      actions={
        apart && (
          <MoreMenu
            name={title}
            items={[
              {
                id: 'apart',
                label: apart.label,
                danger: true,
                disabled: saving,
                onSelect: () => run(apart.run),
              },
            ]}
          />
        )
      }
    >
      <form
        ref={form}
        className="stack"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          void run(onSave);
        }}
        onChange={() => {
          typed.current = true;
        }}
      >
        {children}
        <ErrorLine error={error} />
        <footer className="modal-foot">
          <button type="submit" className="primary" disabled={saving}>
            {saving ? (savingLabel ?? tr('common.saving')) : (saveLabel ?? tr('common.save'))}
          </button>
          <button type="button" disabled={saving} onClick={close}>
            {tr('common.cancel')}
          </button>
        </footer>
      </form>
      {asking && (
        <DiscardDialog
          text={tr('newDeal.discard')}
          onDiscard={onClose}
          onKeep={() => setAsking(false)}
        />
      )}
    </Modal>
  );
}
