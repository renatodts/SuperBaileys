'use client';

import { SortableList, useToast } from '@superbaileys/ui';
import { createContext, type ReactNode, useContext } from 'react';
import { createPortal } from 'react-dom';
import type { Me } from '../../lib/types';
import { useT } from '../i18n';
import { RowsSkeleton } from '../skeletons';
import { EmptyState, NoWorkspace } from '../ui';
import { Icon } from '../visual';
import type { OneTimeLink } from './link-holder';

// What the tabs of Settings share (82-settings-page): the page's state, the place of a tab's main
// action, and the one kind of list.

export interface Workspace {
  id: string;
  name: string;
  status: 'active' | 'archived';
  members: number;
  isDefault: boolean;
  /** Where its people sign in: its own domain (80-company-brand). */
  linkDomain: string | null;
}

export interface SettingsView {
  me: Me;
  setMe: (me: Me) => void;
  /** The workspace picked at the top; null for "All workspaces", and in a category with no workspace. */
  workspaceId: string | null;
  /** What is of the platform is picked, not a workspace: the default brand, the shared AI connections. */
  onDefault: boolean;
  /** Every workspace the person manages, archived ones too; null until read (People only). */
  workspaces: Workspace[] | null;
  /** The list could not be read; `reloadWorkspaces` tries again. */
  workspacesFailed: boolean;
  reloadWorkspaces: () => Promise<void>;
  /** Shows a one-time link at the top of the page until it is closed. */
  showLink: (link: OneTimeLink) => void;
  /** Where the tab's main action goes, at the end of the row of tabs. */
  slot: HTMLElement | null;
}

export const SettingsContext = createContext<SettingsView | null>(null);

export function useSettings(): SettingsView {
  const view = useContext(SettingsContext);
  if (!view) throw new Error('outside Settings');
  return view;
}

/** The main action of a tab ("New department"), beside the tabs. */
export function TabAction({ children }: { children: ReactNode }) {
  const { slot } = useSettings();
  return slot ? createPortal(children, slot) : null;
}

export function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <TabAction>
      <button className="primary" type="button" onClick={onClick}>
        {label}
      </button>
    </TabAction>
  );
}

/** A tab that works in one workspace: without one, it says how to get it. */
export function InWorkspace({ children }: { children: (workspaceId: string) => ReactNode }) {
  const { workspaceId } = useSettings();
  return workspaceId ? children(workspaceId) : <NoWorkspace />;
}

export interface RowItem {
  id: string;
  name: ReactNode;
  /** One secondary line under the name. */
  sub?: ReactNode;
  /** One status or role. */
  state?: ReactNode;
  /** The chevron that opens the item, named with it ("Edit Sales"). */
  open?: { label: string; expanded?: boolean; onOpen: () => void };
  /** A button in place of the chevron, for what cannot be opened (an invitation). */
  action?: ReactNode;
}

/** The list of Settings (criterion 7): a name with a line under it, one status, and a chevron. */
export function Rows({
  label,
  head,
  items,
  failed,
  onRetry,
  empty,
  order,
}: {
  label: string;
  /** The titles of the columns: the name's and, if there is one, the status's. */
  head: [string, string?];
  /** Null while it loads. */
  items: RowItem[] | null;
  failed?: string | false;
  onRetry?: () => void;
  empty: string;
  /** The list is put in order by a handle at the start of each row, named with `labelOf`. */
  order?: {
    labelOf: (id: string) => string;
    onMove: (id: string, after: string | null) => Promise<boolean>;
  };
}) {
  const tr = useT();
  const cells = (r: RowItem) => (
    <>
      <td>
        {r.name}
        {r.sub && <div className="muted">{r.sub}</div>}
      </td>
      {head[1] !== undefined && <td>{r.state}</td>}
      <td className="row-end">
        {r.action}
        {r.open && (
          <button
            type="button"
            className="row-open"
            aria-label={r.open.label}
            aria-expanded={r.open.expanded}
            onClick={r.open.onOpen}
          >
            <Icon name="next" />
          </button>
        )}
      </td>
    </>
  );
  if (failed)
    return (
      <div className="empty">
        <p>{failed}</p>
        {onRetry && (
          <button type="button" onClick={onRetry}>
            {tr('common.tryAgain')}
          </button>
        )}
      </div>
    );
  if (!items) return <RowsSkeleton state={head[1] !== undefined} sorted={!!order} />;
  if (items.length === 0) return empty ? <EmptyState title={empty} /> : null;
  return (
    <table className={order ? 'rows rows-sorted' : 'rows'} aria-label={label}>
      <thead>
        <tr>
          {order && (
            <th scope="col" className="sort-cell">
              <span className="sr">{tr('contacts.order')}</span>
            </th>
          )}
          <th scope="col">{head[0]}</th>
          {head[1] !== undefined && <th scope="col">{head[1]}</th>}
          <th scope="col">
            <span className="sr">{tr('common.actions')}</span>
          </th>
        </tr>
      </thead>
      {order ? (
        <SortableList
          as="tbody"
          label={label}
          items={items}
          getId={(r) => r.id}
          getLabel={(r) => order.labelOf(r.id)}
          onMove={order.onMove}
          renderItem={(r, { handle }) => (
            <>
              <td className="sort-cell">{handle}</td>
              {cells(r)}
            </>
          )}
        />
      ) : (
        <tbody>
          {items.map((r) => (
            <tr key={r.id} className={r.open?.expanded ? 'editing' : undefined}>
              {cells(r)}
            </tr>
          ))}
        </tbody>
      )}
    </table>
  );
}
