'use client';

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import {
  type BotReport,
  type BotReportRow,
  dayLabel,
  REPORT_COLUMNS,
  reasonLines,
} from '../../../lib/bots';
import { ApiError, api } from '../../../lib/client';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { useCompanyChoice } from '../../company-choice';
import { ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotTabs } from '../tabs';

type Preset = '7' | '30' | '90' | 'custom';

/** Text for a refused report request (criterion 19). */
function reportErrorText(code: string | undefined): string {
  if (code === 'invalid_request') {
    return 'Período inválido: use datas de início e fim, com no máximo 366 dias.';
  }
  if (code === 'forbidden') return 'Só administradores da empresa veem os relatórios.';
  return 'Não foi possível carregar o relatório. Tente de novo.';
}

/** "Bots > Relatórios" (33-bot-fixes-reports criteria 18-21): runs per flow and period. */
export function BotReports({ me }: { me: Me }) {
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
          setError(reportErrorText(err instanceof ApiError ? err.code : undefined));
        }
      } finally {
        if (ask === latest.current) setLoading(false);
      }
    },
    [companyId],
  );

  // a new company, period preset or grouping reloads at once, a custom period too (with the dates
  // shown); typing a date waits for "Aplicar" (criterion 19, review F2)
  // biome-ignore lint/correctness/useExhaustiveDependencies: from/to only apply on "Aplicar"
  useEffect(() => {
    void load({ preset, from, to, by });
  }, [load, preset, by]);

  const reload = () => void load({ preset, from, to, by });

  const row = (r: BotReportRow, key: string, total = false) => {
    const lines = reasonLines(r);
    const expanded = open === key;
    return (
      <Fragment key={key}>
        <tr className={total ? 'report-total' : undefined}>
          <th scope="row">
            {total ? 'Total' : r.name}
            {r.deleted && !total && <span className="badge neutral">excluído</span>}
            {lines.length > 0 && (
              <button
                type="button"
                className="link"
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : key)}
              >
                {expanded ? 'Ocultar motivos' : 'Ver motivos'}
              </button>
            )}
          </th>
          {REPORT_COLUMNS.map((c) => (
            <td key={c.key} data-label={c.label}>
              {r[c.key] as number}
            </td>
          ))}
          <td data-label="% concluídas">{r.finishedPct === null ? '-' : `${r.finishedPct}%`}</td>
        </tr>
        {expanded && (
          <tr className="report-reasons">
            <td colSpan={REPORT_COLUMNS.length + 2}>
              <ul aria-label={`Motivos de encerramento: ${total ? 'Total' : r.name}`}>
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
        <h1>Bots</h1>
        <BotTabs me={me} current="reports">
          <p className="muted">
            Quantas conversas cada fluxo atendeu, concluiu e passou para uma pessoa no período.
          </p>
          <form
            className="report-filters"
            aria-label="Filtros do relatório"
            onSubmit={(e) => {
              e.preventDefault();
              reload();
            }}
          >
            {companies.length > 1 && (
              <label>
                Empresa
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
              Período
              <select value={preset} onChange={(e) => setPreset(e.target.value as Preset)}>
                <option value="7">Últimos 7 dias</option>
                <option value="30">Últimos 30 dias</option>
                <option value="90">Últimos 90 dias</option>
                <option value="custom">Personalizado</option>
              </select>
            </label>
            {preset === 'custom' && (
              <>
                <label>
                  De
                  <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label>
                  Até
                  <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                </label>
              </>
            )}
            <label>
              Agrupar por
              <select value={by} onChange={(e) => setBy(e.target.value as 'start' | 'end')}>
                <option value="start">Fluxo de entrada</option>
                <option value="end">Fluxo final</option>
              </select>
            </label>
            <button type="submit" className={preset === 'custom' ? 'primary' : undefined}>
              <Icon name="tick" />
              {preset === 'custom' ? 'Aplicar' : 'Atualizar'}
            </button>
          </form>
          <ErrorLine error={error} />
          {report && (
            <p className="muted report-period">
              {report.company.name}: {dayLabel(report.from)} a {dayLabel(report.to)} (
              {report.company.timezone})
            </p>
          )}
          {!companyId ? (
            <p className="empty">Nenhuma empresa para mostrar.</p>
          ) : report === null ? (
            loading ? (
              <p className="empty">Carregando…</p>
            ) : (
              <p className="empty">Não foi possível carregar o relatório.</p>
            )
          ) : report.agents.length === 0 ? (
            <p className="empty">
              <Icon name="bot" size={28} />
              Nenhuma execução de bot neste período.
            </p>
          ) : (
            <div className="scroll-x" aria-busy={loading}>
              <table aria-label="Execuções por fluxo">
                <thead>
                  <tr>
                    <th scope="col">Fluxo</th>
                    {REPORT_COLUMNS.map((c) => (
                      <th key={c.key} scope="col">
                        {c.label}
                      </th>
                    ))}
                    <th scope="col">% concluídas</th>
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
