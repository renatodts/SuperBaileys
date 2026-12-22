'use client';

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  type BotReport,
  type BotReportRow,
  dayLabel,
  reasonLines,
  reportColumns,
} from '../../../lib/bots';
import { ApiError, api } from '../../../lib/client';
import type { Translate } from '../../../lib/i18n';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { useCompanyChoice } from '../../company-choice';
import { useT } from '../../i18n';
import { ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotTabs } from '../tabs';

type Preset = '7' | '30' | '90' | 'custom';

/** Text for a refused report request (criterion 19). */
function reportErrorText(tr: Translate, code: string | undefined): string {
  if (code === 'invalid_request') {
    return tr('reports.invalidPeriodUseStartAndEnd');
  }
  if (code === 'forbidden') return tr('reports.onlyCompanyAdminsSeeTheReports');
  return tr('reports.couldntLoadTheReportTryAgain');
}

/** "Bots > Relatórios" (33-bot-fixes-reports criteria 18-21): runs per flow and period. */
export function BotReports({ me }: { me: Me }) {
  const tr = useT();
  const companies = me.companies
    .filter((c) => c.role === 'admin' || me.isMaster)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const [companyId, setCompanyId] = useCompanyChoice(me.user.id, companies);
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
      if (!companyId) return;
      const ask = ++latest.current;
      const period =
        q.preset === 'custom'
          ? `from=${encodeURIComponent(q.from)}&to=${encodeURIComponent(q.to)}`
          : `days=${q.preset}`;
      setLoading(true);
      try {
        const r = await api<BotReport>(`/bot-reports?companyId=${companyId}&${period}&by=${q.by}`);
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
    [companyId, tr],
  );

  // a new company, period preset or grouping reloads at once, a custom period too (with the dates
  // shown); typing a date waits for "Aplicar" (criterion 19, review F2)
  // biome-ignore lint/correctness/useExhaustiveDependencies: from/to only apply on "Aplicar"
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
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots bot-reports">
        <h1>{tr('common.bots')}</h1>
        <BotTabs me={me} current="reports">
          <p className="muted">{tr('reports.howManyConversationsEachFlowAnswered')}</p>
          <form
            className="report-filters"
            aria-label={tr('reports.reportFilters')}
            onSubmit={(e) => {
              e.preventDefault();
              reload();
            }}
          >
            {companies.length > 1 && (
              <label>
                {tr('common.company')}
                <select value={companyId} onChange={(e) => setCompanyId(e.target.value)}>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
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
              {tr('reports.companyDayToDay2', {
                company: report.company.name,
                day: dayLabel(report.from),
                day2: dayLabel(report.to),
              })}
              {report.company.timezone})
            </p>
          )}
          {!companyId ? (
            <p className="empty">{tr('reports.noCompaniesToShow')}</p>
          ) : report === null ? (
            loading ? (
              <p className="empty">{tr('common.loading')}</p>
            ) : (
              <p className="empty">{tr('reports.couldntLoadTheReport')}</p>
            )
          ) : report.agents.length === 0 ? (
            <p className="empty">
              <Icon name="bot" size={28} />

              {tr('reports.noBotRunsInThisPeriod')}
            </p>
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
        </BotTabs>
      </main>
    </div>
  );
}
