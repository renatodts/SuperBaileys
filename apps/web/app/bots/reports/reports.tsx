'use client';

import { Bone, SkeletonTable } from '@superbaileys/ui';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { type BotReport, type BotReportRow, reasonLines, reportColumns } from '../../../lib/bots';
import { ApiError, api } from '../../../lib/client';
import { storedDayText } from '../../../lib/dates';
import type { Translate } from '../../../lib/i18n';
import type { Me } from '../../../lib/types';
import { useT } from '../../i18n';
import { EmptyState, ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotArea, useBotWorkspace } from '../area';

type Preset = '7' | '30' | '90' | 'custom';

/** Text for a refused report request (criterion 19). */
function reportErrorText(tr: Translate, code: string | undefined): string {
  if (code === 'invalid_request') {
    return tr('reports.invalidPeriodUseStartAndEnd');
  }
  if (code === 'forbidden') return tr('reports.onlyWorkspaceAdminsSeeTheReports');
  return tr('reports.couldntLoadTheReportTryAgain');
}

/** "Bots › Reports" (33-bot-fixes-reports criteria 18-21): runs per flow and period. */
export function BotReports({ me }: { me: Me }) {
  const tr = useT();
  const workspace = useBotWorkspace(me);
  const workspaceId = workspace.id;
  const [preset, setPreset] = useState<Preset>('7');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [by, setBy] = useState<'start' | 'end'>('start');
  const [report, setReport] = useState<BotReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(
    async (q: { preset: Preset; from: string; to: string; by: 'start' | 'end' }) => {
      if (!workspaceId) return;
      const ask = ++latest.current;
      const period =
        q.preset === 'custom'
          ? `from=${encodeURIComponent(q.from)}&to=${encodeURIComponent(q.to)}`
          : `days=${q.preset}`;
      setLoading(true);
      try {
        const r = await api<BotReport>(
          `/bot-reports?workspaceId=${workspaceId}&${period}&by=${q.by}`,
        );
        if (ask !== latest.current) return;
        setReport(r);
        setError(null);
        if (q.preset !== 'custom') {
          setFrom(r.from);
          setTo(r.to);
        }
      } catch (err) {
        // a refused period keeps the last report on screen (criterion 19)
        if (ask === latest.current) {
          setError(reportErrorText(tr, err instanceof ApiError ? err.code : undefined));
        }
      } finally {
        if (ask === latest.current) setLoading(false);
      }
    },
    [workspaceId, tr],
  );

  // a new workspace, period preset or grouping reloads at once, a custom period too (with the dates
  // shown); typing a date waits for "Apply" (criterion 19, review F2)
  // biome-ignore lint/correctness/useExhaustiveDependencies: from/to only apply on "Apply"
  useEffect(() => {
    void load({ preset, from, to, by });
  }, [load, preset, by]);

  const reload = () => void load({ preset, from, to, by });

  const row = (r: BotReportRow, key: string, total = false) => {
    const lines = reasonLines(tr, r);
    const expanded = open === key;
    const name = total ? tr('reports.total') : r.unnamed ? tr('server.deletedFlow') : r.name;
    return (
      <Fragment key={key}>
        <tr className={total ? 'report-total' : undefined}>
          <th scope="row">
            {name}
            {r.deleted && !r.unnamed && !total && (
              <span className="badge neutral">{tr('reports.deleted')}</span>
            )}
            {lines.length > 0 && (
              <button
                type="button"
                className="link"
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : key)}
              >
                {expanded ? tr('reports.hideReasons') : tr('reports.seeReasons')}
              </button>
            )}
          </th>
          {reportColumns(tr).map((c) => (
            <td key={c.key} data-label={c.label}>
              {r[c.key] as number}
            </td>
          ))}
          <td data-label={tr('reports.completed')}>
            {r.finishedPct === null ? '-' : `${r.finishedPct}%`}
          </td>
        </tr>
        {expanded && (
          <tr className="report-reasons">
            <td colSpan={reportColumns(tr).length + 2}>
              <ul aria-label={tr('reports.reasonsForEndingValue', { value: name })}>
                {lines.map((l) => (
                  <li key={l.reason}>
                    <span>{l.text}</span>
                    <strong>{l.n}</strong>
                  </li>
                ))}
              </ul>
            </td>
          </tr>
        )}
      </Fragment>
    );
  };

  return (
    <BotArea me={me} page="reports" workspace={workspace} className="bot-reports">
      <form
        className="report-filters"
        aria-label={tr('reports.reportFilters')}
        onSubmit={(e) => {
          e.preventDefault();
          reload();
        }}
      >
        <label>
          {tr('reports.period')}
          <select value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
            <option value="7">{tr('reports.last7Days')}</option>
            <option value="30">{tr('reports.last30Days')}</option>
            <option value="90">{tr('reports.last90Days')}</option>
            <option value="custom">{tr('reports.custom')}</option>
          </select>
        </label>
        {preset === 'custom' && (
          <>
            <label>
              {tr('reports.from')}
              <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label>
              {tr('reports.to')}
              <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </label>
          </>
        )}
        <label>
          {tr('reports.groupBy')}
          <select value={by} onChange={(e) => setBy(e.target.value as 'start' | 'end')}>
            <option value="start">{tr('reports.entryFlow')}</option>
            <option value="end">{tr('reports.finalFlow')}</option>
          </select>
        </label>
        <button type="submit" className={preset === 'custom' ? 'primary' : undefined}>
          <Icon name="tick" />
          {preset === 'custom' ? tr('common.apply') : tr('reports.refresh')}
        </button>
      </form>
      <ErrorLine error={error} />
      {report && (
        <p className="muted report-period">
          {tr('reports.workspaceDayToDay2', {
            workspace: report.workspace.name,
            day: storedDayText(tr, report.from),
            day2: storedDayText(tr, report.to),
          })}
          {report.workspace.timezone})
        </p>
      )}
      {report === null ? (
        loading || !workspaceId ? (
          <>
            <p className="muted report-period">
              <Bone w={220} /> <Bone w={130} />
            </p>
            <div className="scroll-x">
              <SkeletonTable
                cols={[
                  { label: tr('common.flow') },
                  ...reportColumns(tr).map((c) => ({
                    label: c.label,
                    cell: () => <Bone w={28} />,
                  })),
                  { label: tr('reports.completed'), cell: () => <Bone w={28} /> },
                ]}
              />
            </div>
          </>
        ) : (
          <p className="empty">{tr('reports.couldntLoadTheReport')}</p>
        )
      ) : report.agents.length === 0 ? (
        <EmptyState icon="bot" title={tr('reports.noBotRunsInThisPeriod')} />
      ) : (
        <div className="scroll-x" aria-busy={loading}>
          <table aria-label={tr('reports.runsPerFlow')}>
            <thead>
              <tr>
                <th scope="col">{tr('common.flow')}</th>
                {reportColumns(tr).map((c) => (
                  <th key={c.key} scope="col">
                    {c.label}
                  </th>
                ))}
                <th scope="col">{tr('reports.completed')}</th>
              </tr>
            </thead>
            <tbody>
              {report.agents.map((a, i) => row(a, `${i}:${a.agentId ?? a.name}`))}
              {row(report.totals, 'total', true)}
            </tbody>
          </table>
        </div>
      )}
    </BotArea>
  );
}
