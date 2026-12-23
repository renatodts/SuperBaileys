'use client';

import { SortableList, useToast } from '@superbaileys/ui';
import { createContext, type ReactNode, useContext } from 'react';
import { createPortal } from 'react-dom';
import type { Me } from '../../lib/types';
import { useT } from '../i18n';
import { RowsSkeleton } from '../skeletons';
import { EmptyState, NoCompany } from '../ui';
import { Icon } from '../visual';
import type { Agency } from './agency';
import type { OneTimeLink } from './link-holder';

// What the tabs of Settings share (82-settings-page): the page's state, the place of a tab's main
// action, and the one kind of list.

export interface Company {
  id: string;
  name: string;
  status: 'active' | 'archived';
  members: number;
  isDefault: boolean;
  /** Where its people sign in: its own domain, else the agency's (80-company-brand). */
  linkDomain: string | null;
}

/** The agencies of the installation, for the super-admin in the Agency category. */
export interface AgencyChoice {
  /** Null until read. */
  list: Agency[] | null;
  failed: boolean;
  /** While the active agency changes. */
  busy: boolean;
  /** Always null since 106-toasts: `setNotice` says it in a toast. */
  notice: { id: string; text: string } | null;
  setNotice: (notice: { id: string; text: string } | null) => void;
  /** The agency on screen, known before the list is read. */
  id: string | null;
  picked: Agency | null;
  reload: () => Promise<void>;
  /** Shows an agency; one the person works in (`own`; asked of the api when true) also becomes the active one of the panel. */
  pick: (id: string, own?: boolean) => Promise<void>;
}

export interface SettingsView {
  me: Me;
  setMe: (me: Me) => void;
  /** The company picked at the top; null for "All companies", for the agency's brand and in a category with no company. */
  companyId: string | null;
  /** Every company of the agency, archived ones too; null until read (People and Agency only). */
  companies: Company[] | null;
  /** The list could not be read; `reloadCompanies` tries again. */
  companiesFailed: boolean;
  reloadCompanies: () => Promise<void>;
  agencyDomain: string | null;
  agencies: AgencyChoice;
  /** Opens another tab of the category. */
  openTab: (id: string) => void;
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

/** The main action of a tab ("New queue"), beside the tabs. */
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

/** A tab that works in one company: without one, it says how to get it. */
export function InCompany({ children }: { children: (companyId: string) => ReactNode }) {
  const { companyId } = useSettings();
  return companyId ? children(companyId) : <NoCompany />;
}

/**
 * Says a success in a toast. The first value was the line it drew, and is always null: the screens that
 * still draw it move to `useToast('success')` as their threads end (106-toasts criterion 12).
 */
export function useNotice() {
  return [null, useToast('success')] as const;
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
