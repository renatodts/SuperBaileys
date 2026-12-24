'use client';

import { SortableList, useToast } from '@superbaileys/ui';
import { useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import type { Translate } from '../../lib/i18n';
import { dealCountsText, deleteFunnelText, type Funnel, salesErrorText } from '../../lib/sales';
import { DiscardDialog } from '../discard';
import { useT } from '../i18n';
import { useFunnels } from '../sales/funnels';
import { ConfirmButton, ErrorLine, Modal, MoreMenu } from '../ui';
import { AddButton, Rows } from './parts';

const errorOf = (tr: Translate, err: unknown) =>
  err instanceof ApiError ? salesErrorText(tr, err.code, err.body) : salesErrorText(tr, undefined);

/** Sales › Pipelines (63-sales-pipelines 2-4a, 09-sales 27-29, 92-sales-tabs criterion 12). */
export function Pipelines({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const { funnels, failed, reload } = useFunnels(workspaceId);
  const setError = useToast('error');
  const say = useToast('success');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const funnel = funnels?.find((p) => p.id === editing);

  async function move(id: string, after: string | null) {
    setError(null);
    try {
      await api(`/pipelines/${id}`, { method: 'PATCH', body: { after } });
      void reload();
      say(tr('common.saved'));
      return true;
    } catch (err) {
      setError(errorOf(tr, err));
      // somebody else may have changed the list meanwhile
      void reload();
      return false;
    }
  }

  return (
    <>
      <AddButton label={tr('sales.newPipeline')} onClick={() => setCreating(true)} />
      <Rows
        label={tr('sales.pipelines')}
        head={[tr('sales.pipeline')]}
        empty=""
        failed={failed && tr('sales.couldntLoadThePipeline')}
        onRetry={() => void reload()}
        order={{ labelOf: (id) => funnels?.find((p) => p.id === id)?.name ?? '', onMove: move }}
        items={
          funnels &&
          funnels.map((p) => ({
            id: p.id,
            name: (
              <span className="row-name">
                {p.name}
                {p.isDefault && <span className="chip">{tr('sales.default')}</span>}
              </span>
            ),
            sub: p.stages.map((s) => s.name).join(' · '),
            open: {
              label: tr('sales.editPipeline', { p: p.name }),
              onOpen: () => setEditing(p.id),
            },
          }))
        }
      />
      {creating && (
        <NewPipeline
          workspaceId={workspaceId}
          onClose={() => setCreating(false)}
          onCreated={async (id) => {
            await reload();
            say(tr('common.saved'));
            setCreating(false);
            // its stages come next
            setEditing(id);
          }}
        />
      )}
      {funnel && (
        <PipelineDialog
          key={funnel.id}
          funnel={funnel}
          onClose={() => setEditing(null)}
          reload={reload}
        />
      )}
    </>
  );
}

function NewPipeline({
  workspaceId,
  onClose,
  onCreated,
}: {
  workspaceId: string;
  onClose: () => void;
  onCreated: (id: string) => Promise<void>;
}) {
  const tr = useT();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const body = { workspaceId, name: name.trim() };
      const { id } = await api<{ id: string }>('/pipelines', { method: 'POST', body });
      await onCreated(id);
    } catch (err) {
      setError(errorOf(tr, err));
      setBusy(false);
    }
  }

  return (
    <Modal
      label={tr('sales.newPipeline')}
      title={tr('sales.newPipeline')}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="new-pipeline" disabled={busy}>
            {tr('sales.add')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id="new-pipeline" className="stack" onSubmit={(e) => void create(e)}>
        <label>
          {tr('common.name')}
          <input required value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        </label>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

/** One pipeline: its name, its stages in order, whether it is the default. Each change is saved at once. */
function PipelineDialog({
  funnel,
  onClose,
  reload,
}: {
  funnel: Funnel;
  onClose: () => void;
  reload: () => Promise<unknown>;
}) {
  const tr = useT();
  const [error, setError] = useState<string | null>(null);
  const say = useToast('success');
  // what is typed, by the pipeline's or a stage's id
  const [names, setNames] = useState<Record<string, string>>({});
  const [added, setAdded] = useState('');
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [asking, setAsking] = useState(false);
  const saving = useRef(new Set<Promise<boolean>>());

  /** `wait` is off for a move: the list already shows it, and the next one may start. */
  function run(fn: () => Promise<unknown>, wait = true): Promise<boolean> {
    const act = async () => {
      // a refusal of another one on its way stays to be read
      if (saving.current.size === 0) setError(null);
      try {
        await fn();
        const read = reload();
        if (wait) await read;
        say(tr('common.saved'));
        return true;
      } catch (err) {
        setError(errorOf(tr, err));
        void reload();
        return false;
      }
    };
    const mine = act();
    saving.current.add(mine);
    return mine.finally(() => saving.current.delete(mine));
  }

  /** Leaving the field saves its name; one that is refused goes back to what it was. */
  function rename(path: string, id: string, now: string) {
    const v = (names[id] ?? now).trim();
    const drop = () => setNames(({ [id]: _, ...rest }) => rest);
    if (!v || v === now) return drop();
    void run(() => api(`${path}/${id}`, { method: 'PATCH', body: { name: v } })).then(drop);
  }

  /** The name still in a field is saved first, and a refusal is read before the dialog goes. */
  async function close() {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (!(await Promise.all(saving.current)).every(Boolean)) return;
    if (added.trim()) setAsking(true);
    else onClose();
  }

  /** Asks the api first: what the funnel holds and which flows use it (63-sales-pipelines criterion 4a). */
  async function askDelete() {
    setError(null);
    try {
      const u = await api<{
        deals: { open: number; won: number; lost: number };
        flows: string[];
      }>(`/pipelines/${funnel.id}/usage`);
      if (dealCountsText(tr, u.deals)) {
        setError(salesErrorText(tr, 'pipeline_not_empty', u.deals));
      } else setDeleting(u.flows);
    } catch (err) {
      setError(errorOf(tr, err));
      void reload();
    }
  }

  const title = tr('sales.editPipeline', { p: funnel.name });
  return (
    <Modal
      label={title}
      title={title}
      onClose={() => void close()}
      actions={
        !funnel.isDefault && (
          <MoreMenu
            name={funnel.name}
            items={[
              {
                id: 'delete',
                label: tr('sales.deletePipeline'),
                danger: true,
                onSelect: () => askDelete(),
              },
            ]}
          />
        )
      }
      footer={
        <>
          <button className="primary" type="button" onClick={() => void close()}>
            {tr('common.close')}
          </button>
          {!funnel.isDefault && (
            <>
              <ConfirmButton
                label={tr('sales.makeDefault')}
                question={tr('sales.makePTheDefaultPipelineDeals', { p: funnel.name })}
                onConfirm={async () => {
                  await run(() =>
                    api(`/pipelines/${funnel.id}`, { method: 'PATCH', body: { isDefault: true } }),
                  );
                }}
              />
            </>
          )}
        </>
      }
    >
      <div className="stack">
        <label>
          {tr('common.name')}
          <input
            value={names[funnel.id] ?? funnel.name}
            maxLength={40}
            onChange={(e) => setNames({ ...names, [funnel.id]: e.target.value })}
            onBlur={() => rename('/pipelines', funnel.id, funnel.name)}
          />
        </label>
        <h3>{tr('sales.pipelineStages')}</h3>
        {/* 41-base-components criteria 1-4: drag a handle (mouse, finger or keyboard), one move at a time */}
        <SortableList
          className="stage-list"
          label={tr('sales.pipelineStages')}
          items={funnel.stages}
          getId={(s) => s.id}
          getLabel={(s) => s.name}
          onMove={(id, after) =>
            run(() => api(`/stages/${id}`, { method: 'PATCH', body: { after } }), false)
          }
          renderItem={(s, { handle }) => (
            <>
              {handle}
              <input
                aria-label={tr('sales.nameOfTheStageS', { s: s.name })}
                value={names[s.id] ?? s.name}
                maxLength={40}
                onChange={(e) => setNames({ ...names, [s.id]: e.target.value })}
                onBlur={() => rename('/stages', s.id, s.name)}
              />
              <MoreMenu
                name={s.name}
                items={[
                  {
                    id: 'delete',
                    label: tr('common.delete'),
                    danger: true,
                    question: tr('sales.deleteTheStageSItIs', { s: s.name }),
                    onSelect: async () => {
                      await run(() => api(`/stages/${s.id}`, { method: 'DELETE' }));
                    },
                  },
                ]}
              />
            </>
          )}
        />
        <form
          className="stage-new"
          onSubmit={(e) => {
            e.preventDefault();
            const v = added.trim();
            if (!v) return;
            const body = { pipelineId: funnel.id, name: v };
            setAdded('');
            void run(() => api('/stages', { method: 'POST', body })).then((ok) => {
              // refused: what was typed comes back, unless something else is there by now
              if (!ok) setAdded((now) => now || added);
            });
          }}
        >
          <label>
            {tr('sales.newStage')}
            <input value={added} maxLength={40} onChange={(e) => setAdded(e.target.value)} />
          </label>
          <button type="submit">{tr('sales.add')}</button>
        </form>
        <ErrorLine error={error} />
      </div>
      {asking && (
        <DiscardDialog
          text={tr('dealPage.discard')}
          onDiscard={onClose}
          onKeep={() => setAsking(false)}
        />
      )}
      {deleting && (
        <Modal
          label={tr('sales.deletePipeline')}
          title={tr('sales.deletePipeline')}
          onClose={() => setDeleting(null)}
          footer={
            <>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  setDeleting(null);
                  void run(() => api(`/pipelines/${funnel.id}`, { method: 'DELETE' })).then(
                    (ok) => ok && onClose(),
                  );
                }}
              >
                {tr('common.delete')}
              </button>
              <button type="button" onClick={() => setDeleting(null)}>
                {tr('common.cancel')}
              </button>
            </>
          }
        >
          <p>{deleteFunnelText(tr, funnel.name, deleting)}</p>
        </Modal>
      )}
    </Modal>
  );
}
