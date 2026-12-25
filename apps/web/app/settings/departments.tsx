'use client';

import { type Chip, ChipsInput, Switch, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import type { AgentList } from '../../lib/bots';
import { ApiError, api } from '../../lib/client';
import {
  DEPARTMENT_NAME_MAX,
  type Department,
  departmentBotHint,
  departmentErrorText,
  MAX_OPEN_DEFAULT,
  MAX_OPEN_LIMIT,
  peopleChips,
} from '../../lib/departments';
import type { Translate } from '../../lib/i18n';
import { joinNames } from '../../lib/join-names';
import { numbersHref } from '../../lib/numbers';
import { useT } from '../i18n';
import { ErrorLine, Hint, Modal, MoreMenu } from '../ui';
import { AddButton, Rows } from './parts';

const errorOf = (tr: Translate, err: unknown) =>
  departmentErrorText(tr, err instanceof ApiError ? err.code : undefined);

/** Service › Departments (58-inbox-queues criterion 1, 82-settings-page criterion 14). */
export function DepartmentsAdmin({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const [list, setList] = useState<Department[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<Department | 'new' | null>(null);

  const load = useCallback(async () => {
    try {
      setList(await api<Department[]>(`/departments?workspaceId=${workspaceId}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [workspaceId]);
  useEffect(() => {
    void load();
  }, [load]);
  const toast = useToast('success');
  const done = async (said: string) => {
    setEditing(null);
    toast(said);
    await load();
  };

  return (
    <>
      <AddButton label={tr('departments.newDepartment')} onClick={() => setEditing('new')} />
      <Rows
        label={tr('departments.workspaceDepartments')}
        head={[tr('common.department'), tr('departments.distribution')]}
        empty={tr('departments.noDepartmentsYet')}
        failed={failed && tr('departments.couldntLoadTheDepartments')}
        onRetry={() => void load()}
        items={
          list &&
          list.map((q) => ({
            id: q.id,
            name: q.name,
            sub: (
              <>
                {q.members.map((m) => m.name).join(', ') || tr('departments.noPeople')}
                {q.bot && ` · ${tr('settings.botNamed', { bot: q.bot.name })}`}
                {q.bot && !q.bot.active && (
                  <>
                    {' '}
                    <span className="badge neutral">{tr('common.inactive')}</span>
                  </>
                )}
              </>
            ),
            state: q.autoAssign ? tr('departments.automatic') : tr('departments.manual'),
            open: { label: tr('departments.editQ', { q: q.name }), onOpen: () => setEditing(q) },
          }))
        }
      />
      {editing && (
        <DepartmentDialog
          department={editing === 'new' ? null : editing}
          workspaceId={workspaceId}
          onClose={() => setEditing(null)}
          onDone={done}
        />
      )}
    </>
  );
}

function DepartmentDialog({
  department,
  workspaceId,
  onClose,
  onDone,
}: {
  department: Department | null;
  workspaceId: string;
  onClose: () => void;
  /** Closed with what the toast says. */
  onDone: (said: string) => Promise<void>;
}) {
  const tr = useT();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [auto, setAuto] = useState(department?.autoAssign ?? false);
  const [people, setPeople] = useState<Chip[] | null>(null);
  const [members, setMembers] = useState<Chip[]>([]);
  // the department's own bot shows, and stays picked, before the others arrive
  const [bots, setBots] = useState<{ id: string; name: string; active: boolean }[]>(
    department?.bot ? [department.bot] : [],
  );
  const [botId, setBotId] = useState(department?.bot?.id ?? '');
  const title = department
    ? tr('departments.editDepartment', { department: department.name })
    : tr('departments.newDepartment');

  // biome-ignore lint/correctness/useExhaustiveDependencies: the members of the department it opened with
  useEffect(() => {
    let gone = false;
    api<{ id: string; name: string }[]>(`/departments/assignees?workspaceId=${workspaceId}`).then(
      (r) => {
        if (gone) return;
        const all = peopleChips(r);
        setPeople(all);
        setMembers(all.filter((p) => department?.members.some((m) => m.id === p.id)));
      },
      (err) => {
        if (!gone) setError(errorOf(tr, err));
      },
    );
    api<AgentList>(`/bot-agents?workspaceId=${workspaceId}`).then(
      (r) => {
        if (!gone) setBots(r.items);
      },
      (err) => {
        if (!gone) setError(errorOf(tr, err));
      },
    );
    return () => {
      gone = true;
    };
  }, [workspaceId, tr]);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !people) return;
    const f = new FormData(e.currentTarget);
    const body = {
      name: String(f.get('name') ?? ''),
      autoAssign: auto,
      maxOpen: auto ? Number(f.get('maxOpen')) : (department?.maxOpen ?? MAX_OPEN_DEFAULT),
      memberIds: members.flatMap((m) => (m.id ? [m.id] : [])),
      // only a choice made here: somebody else may have changed it meanwhile
      ...(botId === (department?.bot?.id ?? '') ? {} : { botAgentId: botId || null }),
    };
    setBusy(true);
    setError(null);
    try {
      if (department) await api(`/departments/${department.id}`, { method: 'PATCH', body });
      else await api('/departments', { method: 'POST', body: { workspaceId, ...body } });
    } catch (err) {
      setError(errorOf(tr, err));
      setBusy(false);
      return;
    }
    await onDone(tr('common.saved'));
  }
  async function remove(id: string) {
    setError(null);
    try {
      await api(`/departments/${id}`, { method: 'DELETE' });
    } catch (err) {
      setError(errorOf(tr, err));
      return;
    }
    await onDone(tr('departments.deleted'));
  }

  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      actions={
        department && (
          <MoreMenu
            name={department.name}
            items={[
              {
                id: 'delete',
                label: tr('common.delete'),
                danger: true,
                question: department.flows?.length
                  ? tr('departments.deleteTheDepartmentUsedByFlows', {
                      q: department.name,
                      flows: joinNames(tr, department.flows),
                    })
                  : tr('departments.deleteTheDepartmentQItsConversations', { q: department.name }),
                onSelect: () => remove(department.id),
              },
            ]}
          />
        )
      }
      footer={
        <>
          <button className="primary" type="submit" form="department" disabled={busy || !people}>
            {tr('common.save')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id="department" className="stack" onSubmit={save} aria-label={title}>
        <label>
          {tr('common.name')}
          <input
            name="name"
            required
            maxLength={DEPARTMENT_NAME_MAX}
            defaultValue={department?.name ?? ''}
            placeholder={tr('common.eGSales')}
            autoComplete="off"
          />
        </label>
        <div className="chips-field">
          <span className="field-label">{tr('common.people')}</span>
          <ChipsInput
            label={tr('common.people')}
            placeholder={tr('departments.addPerson')}
            restricted
            suggestions={people ?? []}
            items={members}
            onChange={setMembers}
            disabled={!people}
          />
        </div>
        <label>
          {tr('common.bot')}
          <select
            value={botId}
            onChange={(e) => setBotId(e.target.value)}
            aria-describedby="department-bot-help"
          >
            <option value="">{tr('departments.noBot')}</option>
            {bots.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <Hint id="department-bot-help">
            {departmentBotHint(
              tr,
              bots.find((b) => b.id === botId),
              department?.numbers ?? [],
            )}
          </Hint>
        </label>
        <Switch
          label={tr('departments.distributeAutomatically')}
          description={tr('departments.eachNewConversationGoesToOne')}
          checked={auto}
          onChange={setAuto}
        />
        {auto && (
          <label>
            {tr('departments.limitOfOpenConversationsPerPerson')}
            <input
              name="maxOpen"
              type="number"
              inputMode="numeric"
              required
              min={1}
              max={MAX_OPEN_LIMIT}
              defaultValue={department?.maxOpen ?? MAX_OPEN_DEFAULT}
            />
          </label>
        )}
        {department && (
          <p className="muted">
            {tr('settings.numbersOfTheDepartment')}{' '}
            <a href={numbersHref(workspaceId)}>
              {department.numbers.map((n) => n.label).join(', ') || tr('departments.noNumbers')}
            </a>
            {department.bot && (
              <>
                {' · '}
                <a href={`/bots/${department.bot.id}`}>{tr('settings.openTheBot')}</a>
              </>
            )}
          </p>
        )}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}
