'use client';

import { type ReactNode, useEffect, useRef } from 'react';
import { toolLineText } from '../../../lib/ai';
import type { Flow, StepType } from '../../../lib/bots';
import type { BlockNames } from '../../../lib/canvas';
import { numberText } from '../../../lib/dates';
import {
  isItem,
  otherWays,
  outLabel,
  seenRows,
  stepName,
  type TraceItem,
  type TraceRow,
  toneOf,
  traceLine,
  traceWhy,
} from '../../../lib/flow-trace';
import { useT } from '../../i18n';
import { EmptyState } from '../../ui';
import { Icon } from '../../visual';
import { CheckLine } from '../check-line';
import { StepIcon } from './blocks';

// The "Trace" tab of a flow's test (116-flow-test-trace): one line per step, opened on demand. Its
// words come from `lib/flow-trace.ts`.

interface TraceProps {
  rows: readonly TraceRow[];
  /** The flow as it is on the board; the entries may be of an older one. */
  flow: Flow;
  stale: boolean;
  names: BlockNames;
  fieldLabels: Readonly<Record<string, string>>;
  /** The number of the entry that is open. */
  open: number | null;
  onOpen: (n: number | null) => void;
  /** The box pressed: again on an open entry, it comes back into view. */
  asked: { n: number; seq: number } | null;
  /** Brings a block of the board into view. */
  onShowStep: (id: string) => void;
}

function Pairs({ rows }: { rows: { name: string; value: ReactNode }[] }) {
  return (
    <dl className="trace-pairs">
      {rows.map((r) => (
        <div key={r.name}>
          <dt>{r.name}</dt>
          <dd>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function More({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="trace-more">
      <summary>
        <Icon name="down" size={14} />
        {title}
      </summary>
      {children}
    </details>
  );
}

function Details({
  item,
  names,
  flow,
  fieldLabels,
  onShowStep,
}: { item: TraceItem } & Omit<TraceProps, 'rows' | 'stale' | 'open' | 'onOpen' | 'asked'>) {
  const tr = useT();
  const { step, ai, call } = item;
  const typeOf = (id: string): StepType | undefined =>
    step.flow ? undefined : flow.steps[id]?.type;
  const others = otherWays(item);
  const seen = seenRows(tr, item, names, fieldLabels);
  const why = traceWhy(tr, item, names);
  const sent = step.sent.filter((t) => t.trim());
  return (
    <div className="trace-details">
      {why.length > 0 && (
        <section>
          <h4>{tr('trace.why')}</h4>
          {why.map((t) => (
            <p key={t}>{t}</p>
          ))}
        </section>
      )}
      {ai?.check && (
        <section>
          <h4>{tr('trace.checkedAnswer')}</h4>
          <CheckLine check={ai.check} />
        </section>
      )}
      {step.via && (
        <p className="trace-to">
          {tr('trace.wentTo')}{' '}
          <strong>
            {step.to
              ? stepName(tr, step.to, typeOf(step.to))
              : tr('flow.endOfTheFlowAttendantTakes')}
          </strong>
        </p>
      )}
      {sent.length > 0 && (
        <section>
          <h4>{tr('trace.whatItSent')}</h4>
          {sent.map((t, i) => (
            <p key={`${i.toString()}-${t}`} className="trace-sent">
              {t}
            </p>
          ))}
        </section>
      )}
      {others.length > 0 && (
        <More title={tr('trace.otherWays')}>
          <ul className="trace-ways">
            {others.map((o) => (
              <li key={o.via}>
                <strong>{outLabel(tr, o)}</strong>
                {o.when && <span>{o.when}</span>}
                <span className="muted">
                  →{' '}
                  {o.to ? stepName(tr, o.to, typeOf(o.to)) : tr('flow.endOfTheFlowAttendantTakes')}
                </span>
              </li>
            ))}
          </ul>
        </More>
      )}
      <More title={tr('trace.whatItHad')}>
        {seen.length > 0 ? (
          <Pairs rows={seen} />
        ) : (
          <p className="muted">{tr('trace.nothingElse')}</p>
        )}
      </More>
      {ai && (ai.asked || (ai.tools?.length ?? 0) > 0) && (
        <More title={tr('trace.aiDetails')}>
          <Pairs
            rows={[
              { name: tr('flow.aiAgent'), value: ai.agentName },
              ...(ai.asked
                ? [
                    { name: tr('common.model'), value: ai.asked.model },
                    { name: tr('trace.messagesRead'), value: ai.asked.messages },
                    {
                      name: tr('trace.spent'),
                      value: tr('ai.prompttokensCompletiontokensTokensSecondsS', {
                        promptTokens: ai.promptTokens,
                        completionTokens: ai.completionTokens,
                        seconds: numberText(tr, ai.durationMs / 1000, {
                          maximumFractionDigits: 1,
                        }),
                      }),
                    },
                  ]
                : []),
              ...(ai.asked?.goal ? [{ name: tr('trace.aiGoal'), value: ai.asked.goal }] : []),
              ...(ai.asked?.instructions
                ? [{ name: tr('trace.aiInstructions'), value: ai.asked.instructions }]
                : []),
            ]}
          />
        </More>
      )}
      {ai?.tools && ai.tools.length > 0 && (
        <More title={tr('trace.toolsUsed')}>
          <ul className="trace-ways">
            {ai.tools.map((t, i) => (
              <li key={`${i.toString()}-${t.name}`}>
                <span>{t.detail ? `${t.label}: ${t.detail}` : toolLineText(tr, t)}</span>
              </li>
            ))}
          </ul>
        </More>
      )}
      {call && (call.preview || Object.keys(call.saved).length > 0) && (
        <More title={tr('trace.callDetails')}>
          <Pairs
            rows={Object.entries(call.saved).map(([name, value]) => ({
              name,
              value: value || tr('common.empty'),
            }))}
          />
          {call.preview && <pre>{call.preview}</pre>}
        </More>
      )}
      {!step.flow && flow.steps[step.id] && (
        <button type="button" className="trace-show" onClick={() => onShowStep(step.id)}>
          <Icon name="fit" size={15} /> {tr('flow.seeInTheFlow')}
        </button>
      )}
    </div>
  );
}

export function Trace({ rows, stale, open, onOpen, asked, ...shared }: TraceProps) {
  const tr = useT();
  const list = useRef<HTMLOListElement>(null);
  // an entry opened from its block may be far down the list
  // biome-ignore lint/correctness/useExhaustiveDependencies: a second press of the box scrolls again
  useEffect(() => {
    if (open === null) return;
    list.current?.querySelector(`[data-n="${open}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, asked]);
  // with no entry open, the last step stays in sight while the test goes on
  // biome-ignore lint/correctness/useExhaustiveDependencies: only new rows move the list
  useEffect(() => {
    if (open === null) list.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [rows.length]);
  if (rows.length === 0)
    return (
      <EmptyState icon="list" title={tr('trace.traceEmpty')} text={tr('trace.traceEmptyText')} />
    );
  let inFlow: string | undefined;
  return (
    <>
      {stale && <p className="trace-stale">{tr('trace.traceStale')}</p>}
      <ol className="trace-list" ref={list}>
        {rows.map((r, i) => {
          if (!isItem(r))
            return (
              <li key={`said-${i.toString()}`} className="trace-said">
                {tr('trace.customerWrote', { said: r.said })}
              </li>
            );
          const shown = open === r.n;
          const entered = r.step.flow && r.step.flow.id !== inFlow ? r.step.flow.name : null;
          inFlow = r.step.flow?.id;
          return (
            <li key={r.n} data-n={r.n} className={`trace-item ${toneOf(r)}`}>
              {entered && <p className="trace-flow">{tr('trace.inTheFlow', { name: entered })}</p>}
              <button
                type="button"
                className="trace-line"
                aria-expanded={shown}
                onClick={() => onOpen(shown ? null : r.n)}
              >
                <span className="trace-n">{r.n}</span>
                <span className="trace-text">
                  <span className="trace-step">
                    <StepIcon type={r.step.type} /> {stepName(tr, r.step.id, r.step.type)}
                  </span>
                  <span className="trace-what">
                    {traceLine(tr, r, shared.names, r.old ? null : shared.flow)}
                  </span>
                </span>
                <Icon name="down" size={16} />
              </button>
              {shown && <Details item={r} {...shared} />}
            </li>
          );
        })}
      </ol>
    </>
  );
}
