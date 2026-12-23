'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { type Mode, type ModeState, modeBlocked } from '../../lib/mode';
import { useT } from '../i18n';
import { ModeCards } from '../mode-cards';
import { ErrorLine, useRunner } from '../ui';
import { useNotice } from './parts';

/** Platform › Operation mode (91-operation-mode criterion 8). */
export function OperationMode() {
  const tr = useT();
  const router = useRouter();
  const [state, setState] = useState<ModeState | null>(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState<Mode | null>(null);
  const [notice, setNotice] = useNotice();
  const { error, busy, run } = useRunner();
  const load = useCallback(async () => {
    const r = await api<ModeState>('/admin/mode').catch(() => null);
    if (r) setState(r);
    setFailed(!r);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!state)
    return failed ? (
      <div className="empty">
        <p>{tr('mode.couldntLoadTheMode')}</p>
        <button type="button" onClick={() => void load()}>
          {tr('common.tryAgain')}
        </button>
      </div>
    ) : (
      <p className="muted">{tr('common.loading')}</p>
    );

  const mode = picked ?? state.mode;
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    const r = await run(() => api<ModeState>('/admin/mode', { method: 'PUT', body: { mode } }));
    if (!r) return;
    setState(r);
    setPicked(null);
    setNotice(tr('mode.modeSaved'));
    // the menu, the tabs and the pickers follow `me`
    router.refresh();
  }
  return (
    <form className="ui-card" onSubmit={(e) => void save(e)} aria-label={tr('mode.operationMode')}>
      <ModeCards
        legend={tr('mode.operationMode')}
        hideLegend
        value={mode}
        onChange={(m) => {
          setNotice(null);
          setPicked(m);
        }}
        blocked={(m) => modeBlocked(tr, m, state)}
      />
      <ErrorLine error={error} />
      {notice}
      <div className="row-actions">
        <button className="primary" type="submit" disabled={busy || mode === state.mode}>
          {busy ? tr('common.saving') : tr('common.save')}
        </button>
      </div>
    </form>
  );
}
