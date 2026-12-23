'use client';

import { type ReactNode, useState } from 'react';
import { useT } from '../../../i18n';

export interface GlobalListItem {
  id: string;
  name: string;
  /** One short state; `warn` says why it can't be used. */
  state: string;
  tone: 'on' | 'off' | 'warn';
}

const TONE = { on: 'badge', off: 'badge neutral', warn: 'badge warn' } as const;

/**
 * The global skills or MCP servers on the agent's page (96-global-tool-defaults criterion 9): a list
 * to read, whose "Edit" shows the switches (`children`) in its place.
 */
export function GlobalList({
  title,
  items,
  children,
}: {
  title: string;
  items: GlobalListItem[];
  children: ReactNode;
}) {
  const tr = useT();
  const [editing, setEditing] = useState(false);
  return (
    <fieldset className="tool-group" aria-label={title}>
      <div className="tool-head">
        <span className="tool-group-title">{title}</span>
        <button
          type="button"
          className="quiet"
          aria-label={tr(editing ? 'ai.doneName' : 'ai.editName', { name: title })}
          onClick={() => setEditing(!editing)}
        >
          {editing ? tr('ai.done') : tr('common.edit')}
        </button>
      </div>
      {editing ? (
        children
      ) : (
        <ul className="tool-list global-list">
          {items.map((i) => (
            <li key={i.id}>
              <span>{i.name}</span>
              <span className={TONE[i.tone]}>{i.state}</span>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
