'use client';

import { Bone, Modal, Skeleton, useToast } from '@superbaileys/ui';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from '../../lib/client';
import { type Mode, type ModeState, modeBlocked, modeHelp, modeText } from '../../lib/mode';
import { useT } from '../i18n';
import { ModeCards } from '../mode-cards';
import { ErrorLine, useRunner } from '../ui';
import { BlockFailed, InstallationBlock } from './installation-block';
import { useSettings } from './parts';

/** Platform › Installation: the operation mode (91-operation-mode criterion 8, 136-installation-tab 4). */
export function OperationMode() {
  const tr = useT();
  const { me } = useSettings();
  const router = useRouter();
  const [state, setState] = useState<ModeState | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const setNotice = useToast('success');
  const load = useCallback(async () => {
    const r = await api<ModeState>('/admin/mode').catch(() => null);
    if (r) setState(r);
    setFailed(!r);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const title = tr('mode.operationMode');
  if (!state)
    return failed ? (
      <BlockFailed title={title} text={tr('mode.couldntLoadTheMode')} onRetry={() => void load()} />
    ) : (
      <Skeleton>
        <InstallationBlock title={title} line={<ModeLine mode={me.mode ?? 'workspaces'} />}>
          <Bone kind="button" w={112} />
        </InstallationBlock>
      </Skeleton>
    );

  return (
    <>
      <InstallationBlock title={title} line={<ModeLine mode={state.mode} />}>
        <button
          type="button"
          onClick={() => {
            setNotice(null);
            setOpen(true);
          }}
        >
          {tr('mode.changeMode')}
        </button>
      </InstallationBlock>
      {open && (
        <ModeDialog
          state={state}
          onRefused={load}
          onSaved={(s) => {
            setState(s);
            setOpen(false);
            setNotice(tr('mode.modeSaved'));
            // the menu, the tabs and the pickers follow `me`
            router.refresh();
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function ModeLine({ mode }: { mode: Mode }) {
  const { name, line } = modeText(useT(), mode);
  return (
    <>
      <strong>{name}</strong> · {line}
    </>
  );
}

/** What is picked and what was answered live only while it is open. */
function ModeDialog({
  state,
  onRefused,
  onSaved,
  onClose,
}: {
  state: ModeState;
  /** What is active may have changed meanwhile. */
  onRefused: () => Promise<void>;
  onSaved: (state: ModeState) => void;
  onClose: () => void;
}) {
  const tr = useT();
  const form = useId();
  const [picked, setPicked] = useState<Mode | null>(null);
  // an object: a second press on the same card shows the answer again
  const [tried, setTried] = useState<{ mode: Mode } | null>(null);
  const help = useRef<HTMLDivElement>(null);
  const { error, busy, run } = useRunner();
  // on a phone the cards are a column, and the answer to a press on the first is below the last
  useEffect(() => {
    if (tried) help.current?.scrollIntoView({ block: 'nearest' });
  }, [tried]);

  const mode = picked ?? state.mode;
  const why = tried && modeHelp(tr, tried.mode, state);
  const title = tr('mode.operationMode');
  const close = () => {
    if (!busy) onClose();
  };
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setTried(null);
    const r = await run(() => api<ModeState>('/admin/mode', { method: 'PUT', body: { mode } }));
    if (r) onSaved(r);
    else await onRefused();
  }
  return (
    <Modal
      label={title}
      title={title}
      size="wide"
      onClose={close}
      footer={
        <>
          <button
            className="primary"
            type="submit"
            form={form}
            disabled={busy || mode === state.mode}
          >
            {busy ? tr('common.saving') : tr('common.save')}
          </button>
          <button type="button" disabled={busy} onClick={close}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id={form} className="stack" onSubmit={(e) => void save(e)}>
        <div>
          <ModeCards
            legend={title}
            hideLegend
            value={mode}
            onChange={(m) => {
              setTried(null);
              setPicked(m);
            }}
            blocked={(m) => modeBlocked(tr, m, state)}
            tried={tried?.mode ?? null}
            inUse={state.mode}
            onBlocked={(m) => setTried({ mode: m })}
          />
          <div role="status" className="mode-answer" ref={help}>
            {why && (
              <div className="mode-help">
                <strong>{why.title}</strong>
                <p>{why.why}</p>
                <p>{why.how}</p>
                <a className="button" href={why.link.href}>
                  {why.link.label}
                </a>
              </div>
            )}
          </div>
        </div>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}
