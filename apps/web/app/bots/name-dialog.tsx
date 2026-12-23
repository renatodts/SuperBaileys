'use client';

import { useState } from 'react';
import { FormDialog } from '../form-dialog';
import { useT } from '../i18n';

/** A new flow or AI agent starts with its name; the rest is on its own page. */
export function NameDialog({
  title,
  placeholder,
  onCreate,
  onClose,
}: {
  title: string;
  placeholder: string;
  /** Goes to the new page, or gives the text of what went wrong. */
  onCreate: (name: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const tr = useT();
  const [name, setName] = useState('');
  return (
    <FormDialog
      title={title}
      saveLabel={tr('bots.create')}
      onSave={() => onCreate(name)}
      onClose={onClose}
    >
      <label>
        {tr('common.name')}
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={placeholder}
          maxLength={60}
          required
        />
      </label>
    </FormDialog>
  );
}
