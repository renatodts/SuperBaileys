'use client';

import { Card, CardFoot, Switch, useToast } from '@superbaileys/ui';
import { useState } from 'react';
import {
  type Connection,
  type ConnectionWorkspace,
  connectionUse,
  inUseText,
  keyProblem,
  providerLine,
  type SharedConnection,
} from '../../lib/ai';
import { ApiError, api } from '../../lib/client';
import { useT } from '../i18n';
import { Modal, type MoreItem, MoreMenu } from '../ui';
import { Icon } from '../visual';

/**
 * One AI connection (121-ai-connections-layout). Active: who uses it and what can be done. Not active:
 * what the provider is for and the one button that turns it on.
 */
export function ConnectionCard({
  connection: c,
  provider,
  own,
  active,
  full = false,
  broken = null,
  workspaces = [],
  several = false,
  busy,
  onTest,
  onEdit,
  onChoose,
  onActivate,
  onDelete,
}: {
  connection: Connection;
  provider: string;
  /** A workspace added it: it is always on, and of nobody else. */
  own?: { note: string | undefined };
  active: boolean;
  /** The month's limit was reached, so it answers nobody until the next one. */
  full?: boolean;
  /** What its last test found wrong. */
  broken?: string | null;
  workspaces?: ConnectionWorkspace[];
  several?: boolean;
  busy: boolean;
  onTest: () => void;
  onEdit: () => void;
  /** Opens the dialog of the workspaces (Workspaces mode). */
  onChoose?: () => void;
  /** Personal, while its workspace is active. */
  onActivate?: ((on: boolean) => void) | undefined;
  onDelete: () => Promise<void>;
}) {
  const tr = useT();
  const problem = active ? (keyProblem(tr, c) ?? broken) : null;
  const allowed = workspaces.filter((w) => c.workspaceIds.includes(w.id)).length;
  const edit: MoreItem = {
    id: 'edit',
    label: tr('common.edit'),
    icon: <Icon name="edit" size={16} />,
    onSelect: onEdit,
  };
  const remove: MoreItem = {
    id: 'delete',
    label: tr('common.delete'),
    danger: true,
    question: tr('connections.deleteTheConnectionC', { c: c.name }),
    onSelect: onDelete,
  };

  return (
    <li id={`connection-${c.id}`}>
      <Card
        className={active ? undefined : 'off'}
        label={c.name}
        icon={<Icon name="spark" />}
        title={
          <>
            {c.name} {problem && <span className="badge warn">{problem}</span>}
            {full && <LimitBadge />}
          </>
        }
        description={
          active ? (
            // nobody to use it while the one workspace of Personal is archived
            several || onActivate || own ? (
              // most are named after their provider: said once
              <>
                <span>
                  {[c.name !== provider && provider, connectionUse(tr, c), own?.note]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {full && <span>{tr('connections.raiseItInEdit')}</span>}
              </>
            ) : (
              provider
            )
          ) : (
            <>
              <span>{tr('connections.providerIs', { provider })}</span>
              <span>{providerLine(tr, c.preset)}</span>
            </>
          )
        }
        actions={
          active ? (
            <>
              <button type="button" disabled={busy} onClick={onTest}>
                {tr('common.test')}
              </button>
              <button type="button" onClick={onEdit}>
                {tr('common.edit')}
              </button>
              <MoreMenu
                name={c.name}
                items={[
                  ...(onActivate
                    ? [
                        {
                          id: 'deactivate',
                          label: tr('connections.deactivateHere'),
                          disabled: busy,
                          icon: <Icon name="minus" size={16} />,
                          onSelect: () => onActivate(false),
                        },
                      ]
                    : []),
                  remove,
                ]}
              />
            </>
          ) : several ? (
            <>
              <button type="button" className="primary" onClick={onChoose}>
                {tr('connections.chooseWorkspaces')}
              </button>
              <MoreMenu name={c.name} items={[edit, remove]} />
            </>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => onActivate?.(true)}
            >
              {tr('connections.activateHere')}
            </button>
          )
        }
      >
        {active && several && (
          <CardFoot>
            <span>
              {tr('connections.nOfMaxWorkspaces', { n: allowed, max: workspaces.length })}
            </span>
            <button type="button" onClick={onChoose}>
              {tr('connections.chooseWorkspaces')}
            </button>
          </CardFoot>
        )}
      </Card>
    </li>
  );
}

const LimitBadge = () => {
  const tr = useT();
  return <span className="badge warn">{tr('connections.monthlyLimitReached')}</span>;
};

/** A connection of the platform that a workspace may use: seen, never changed, by the workspace. */
export function SharedConnectionCard({
  connection: c,
  provider,
  full,
}: {
  connection: SharedConnection;
  provider: string;
  full: boolean;
}) {
  const tr = useT();
  return (
    <li>
      <Card
        label={c.name}
        icon={<Icon name="spark" />}
        title={
          <>
            {c.name} {full && <LimitBadge />}
          </>
        }
        description={
          <>
            <span>{`${c.name === provider ? '' : `${provider} · `}${connectionUse(tr, c)}`}</span>
            {full && <span>{tr('connections.platformCanRaiseIt')}</span>}
          </>
        }
      />
    </li>
  );
}

/** From this many workspaces on, the dialog has a search. */
const SEARCH_FROM = 9;

/** Which workspaces may use a connection: a switch each, answered by a toast. */
export function WorkspacesDialog({
  connection,
  workspaces,
  onChanged,
  onClose,
}: {
  connection: Connection;
  workspaces: ConnectionWorkspace[];
  onChanged: (workspaceId: string, allowed: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const tr = useT();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const say = useToast('success');
  const fail = useToast('error');
  const typed = q.trim().toLowerCase();
  const shown = workspaces.filter((w) => w.name.toLowerCase().includes(typed));

  async function allow(w: ConnectionWorkspace, allowed: boolean) {
    setBusy(true);
    say(null);
    fail(null);
    try {
      await api(`/admin/ai/connections/${connection.id}/workspaces/${w.id}`, {
        method: 'PUT',
        body: { allowed },
      });
      await onChanged(w.id, allowed);
      say(
        tr(allowed ? 'connections.workspaceMayUse' : 'connections.workspaceNoLongerUses', {
          workspace: w.name,
          name: connection.name,
        }),
      );
    } catch (err) {
      fail(
        err instanceof ApiError && err.code === 'connection_in_use'
          ? inUseText(tr, err.body, 'workspace')
          : tr('common.couldntSaveWhat', { what: w.name }),
      );
    }
    setBusy(false);
  }

  const title = tr('connections.workspacesThatMayUse', { name: connection.name });
  return (
    <Modal label={title} title={title} onClose={onClose}>
      <p className="muted">{tr('connections.onlyTheOnesTurnedOn')}</p>
      {workspaces.length >= SEARCH_FROM && (
        <input
          type="search"
          aria-label={tr('connections.searchWorkspaces')}
          placeholder={tr('connections.searchWorkspaces')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      )}
      {shown.length === 0 && (
        <p className="empty">
          {tr(
            workspaces.length ? 'connections.noWorkspaceFound' : 'connections.thereAreNoWorkspaces',
          )}
        </p>
      )}
      <div className="tool-list">
        {shown.map((w) => (
          <Switch
            key={w.id}
            className="tool-row"
            label={<b>{w.name}</b>}
            checked={connection.workspaceIds.includes(w.id)}
            busy={busy}
            onChange={(on) => void allow(w, on)}
          />
        ))}
      </div>
    </Modal>
  );
}
