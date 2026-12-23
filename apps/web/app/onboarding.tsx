'use client';

import { Tour } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { lacksCompany } from '../lib/brand';
import { api } from '../lib/client';
import {
  type FirstStep,
  type FirstSteps,
  firstStepsOf,
  stillToSee,
  tourSteps,
} from '../lib/onboarding';
import type { Me } from '../lib/types';
import { useBrand } from './brand';
import { useRealtime } from './chrome';
import { useT } from './i18n';
import { usePhone } from './phone';
import { Modal } from './ui';
import { Icon } from './visual';

/**
 * The welcome, the tour and the first steps (95-ux-review criteria 13-16). It lives above the open
 * conversation, so who ends the last step inside one still finds "All set" on the way back.
 */
export function useOnboarding(me: Me) {
  const [welcome, setWelcome] = useState(() => stillToSee(me, 'tour'));
  const [touring, setTouring] = useState(false);
  const [wanted, setWanted] = useState(
    () => stillToSee(me, 'steps') && me.canManageTeam && !lacksCompany(me),
  );
  const [done, setDone] = useState<FirstSteps | null>(null);
  // it ended for the person even when it could not be saved: the worst is to see it once more
  const save = useCallback((onboarding: 'tour' | 'steps') => {
    const body = { onboarding };
    api('/me/preferences', { method: 'PATCH', body, keepalive: true }).catch(() => undefined);
  }, []);

  const mode = me.mode;
  const first = useRef(true);
  const load = useCallback(async () => {
    const r = await api<FirstSteps>('/me/first-steps').catch(() => null);
    if (!r) return;
    const complete = firstStepsOf({ mode }, r).every((s) => s.done);
    // an account that was already set up has nothing to see, now or later
    if (complete && first.current) setWanted(false);
    if (complete) save('steps');
    first.current = false;
    setDone(r);
  }, [mode, save]);
  // never under the welcome
  const turn = wanted && !welcome && !touring;
  useEffect(() => {
    if (turn) void load();
  }, [turn, load]);
  const steps = turn && done ? firstStepsOf(me, done) : null;
  const pending = steps?.some((s) => !s.done) ?? false;
  // a burst of messages asks once
  const later = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(later.current), []);
  useRealtime((e) => {
    if (!pending || !['number', 'message', 'conversation'].includes(e.kind)) return;
    clearTimeout(later.current);
    later.current = setTimeout(() => void load(), 1000);
  });

  return {
    welcome,
    touring,
    steps,
    start: useCallback(() => {
      setWelcome(false);
      setTouring(true);
    }, []),
    end: useCallback(() => {
      setWelcome(false);
      setTouring(false);
      save('tour');
    }, [save]),
    endSteps: useCallback(() => {
      setWanted(false);
      save('steps');
    }, [save]),
  };
}

export function Welcome({ onStart, onClose }: { onStart: () => void; onClose: () => void }) {
  const tr = useT();
  const brand = useBrand();
  const title = tr('onboarding.welcomeTo', { brand: brand.appName });
  return (
    <Modal label={title} onClose={onClose}>
      <div className="hello">
        <div className="hello-scene" aria-hidden="true">
          <span className="hello-in">
            <i />
            <i />
          </span>
          <span className="hello-bot">
            <Icon name="bot" size={16} />
            <i />
          </span>
          <span className="hello-out">
            <i />
            <Icon name="tick" size={16} />
          </span>
        </div>
        <h2>{title}</h2>
        <p>{tr('onboarding.oneMinuteToKnow')}</p>
        <button type="button" className="primary" onClick={onStart}>
          {tr('onboarding.startTheTour')}
        </button>
        <button type="button" className="link" onClick={onClose}>
          {tr('onboarding.notNow')}
        </button>
        <small className="muted">{tr('onboarding.youCanSeeItAgain')}</small>
      </div>
    </Modal>
  );
}

export function InboxTour({ me, onClose }: { me: Me; onClose: () => void }) {
  const tr = useT();
  const phone = usePhone();
  return <Tour steps={tourSteps(tr, me, phone)} onClose={onClose} />;
}

/** What is left to set up, for who manages a company. */
export function FirstStepsCard({ steps, onClose }: { steps: FirstStep[]; onClose: () => void }) {
  const tr = useT();
  const phone = usePhone();
  const complete = steps.every((s) => s.done);
  const count = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done);
  const head = (
    <>
      <strong>{tr(complete ? 'onboarding.allSet' : 'onboarding.firstSteps')}</strong>
      <span className="muted">
        {tr('onboarding.doneOfTotal', { done: count, total: steps.length })}
      </span>
      <progress value={count} max={steps.length} aria-label={tr('onboarding.firstSteps')} />
    </>
  );
  const body = (
    <>
      {complete ? (
        <p className="muted">{tr('onboarding.allSetText')}</p>
      ) : (
        <ol>
          {steps.map((s) => {
            const words = (
              <>
                <span className="step-mark">{s.done && <Icon name="tick" size={14} />}</span>
                <span className="step-words">
                  <b>{tr(s.label)}</b>
                  {!s.done && <small>{tr(s.why)}</small>}
                </span>
                {s.done && <span className="sr">{tr('onboarding.stepDone')}</span>}
              </>
            );
            return (
              <li key={s.id} className={s.done ? 'done' : s === next ? 'next' : undefined}>
                {s.href && !s.done ? (
                  <a href={s.href}>
                    {words}
                    <Icon name="next" size={16} />
                  </a>
                ) : (
                  <div>{words}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <button type="button" className="link" onClick={onClose}>
        {tr(complete ? 'common.close' : 'onboarding.hide')}
      </button>
    </>
  );
  return phone ? (
    <details className="first-steps">
      <summary>{head}</summary>
      {body}
    </details>
  ) : (
    <section className="first-steps" aria-label={tr('onboarding.firstSteps')}>
      <header>{head}</header>
      {body}
    </section>
  );
}
