'use client';

import { Bone, Skeleton, useToast } from '@superbaileys/ui';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/client';
import { type Mode, type ModeState, modeBlocked, modeHelp, severalAgencies } from '../../lib/mode';
import { useT } from '../i18n';
import { ModeCards } from '../mode-cards';
import { ModeBones } from '../skeletons';
import { ErrorLine, useRunner } from '../ui';
import { useSettings } from './parts';

/** Platform › General: the operation mode (91-operation-mode criterion 8). */
export function OperationMode() {
  const tr = useT();
  const router = useRouter();
  const { me } = useSettings();
  const [state, setState] = useState<ModeState | null>(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState<Mode | null>(null);
  // an object: a second press on the same card shows the answer again
  const [tried, setTried] = useState<{ mode: Mode } | null>(null);
  const help = useRef<HTMLDivElement>(null);
  const setNotice = useToast('success');
  const { error, busy, run } = useRunner();
  const load = useCallback(async () => {
    const r = await api<ModeState>('/admin/mode').catch(() => null);
    if (r) setState(r);
    setFailed(!r);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  // on a phone the cards are a column, and the answer to a press on the first is below the last
  useEffect(() => {
    if (tried) help.current?.scrollIntoView({ block: 'nearest' });
  }, [tried]);

  if (!state)
    return failed ? (
      <div className="empty">
        <p>{tr('mode.couldntLoadTheMode')}</p>
        <button type="button" onClick={() => void load()}>
          {tr('common.tryAgain')}
        </button>
      </div>
    ) : (
      <Skeleton>
        <section className="ui-card">
          <ModeBones n={severalAgencies(me) ? 3 : 2} />
          <div className="row-actions">
            <Bone kind="button" w={84} />
          </div>
        </section>
      </Skeleton>
    );

  const mode = picked ?? state.mode;
  const why = tried && modeHelp(tr, me, tried.mode, state);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    setTried(null);
    const r = await run(() => api<ModeState>('/admin/mode', { method: 'PUT', body: { mode } }));
    // what is active may have changed meanwhile
    if (!r) return void load();
    setState(r);
    setPicked(null);
    setNotice(tr('mode.modeSaved'));
    // the menu, the tabs and the pickers follow `me`
    router.refresh();
  }
  return (
    <form className="ui-card" onSubmit={(e) => void save(e)} aria-label={tr('mode.operationMode')}>
      <div>
        <ModeCards
          legend={tr('mode.operationMode')}
          several={severalAgencies(state)}
          value={mode}
          onChange={(m) => {
            setNotice(null);
            setTried(null);
            setPicked(m);
          }}
          blocked={(m) => modeBlocked(tr, m, state)}
          tried={tried?.mode ?? null}
          onBlocked={(m) => {
            setNotice(null);
            setTried({ mode: m });
          }}
        />
        <div role="status" className="mode-answer" ref={help}>
          {!why && severalAgencies(state) && !severalAgencies({ mode }) && (
            <p className="muted mode-leaving">{tr('mode.agenciesGoesAway')}</p>
          )}
          {why && (
            <div className="mode-help">
              <strong>{why.title}</strong>
              <p>{why.why}</p>
              <p>{why.how}</p>
              {why.link && (
                <a className="button" href={why.link.href}>
                  {why.link.label}
                </a>
              )}
            </div>
          )}
        </div>
      </div>
      <ErrorLine error={error} />
      <div className="row-actions">
        <button className="primary" type="submit" disabled={busy || mode === state.mode}>
          {busy ? tr('common.saving') : tr('common.save')}
        </button>
      </div>
    </form>
  );
}
