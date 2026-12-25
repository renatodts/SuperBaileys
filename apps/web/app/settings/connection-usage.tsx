'use client';

import { formatTokens, type UsageRow } from '../../lib/ai';
import { monthLabel } from '../../lib/dates';
import { minutesUsed } from '../../lib/transcription';
import { useT } from '../i18n';

/** What the connections spent this month; `several` names the workspace of each line. */
export function ConnectionUsage({
  month,
  rows,
  several,
}: {
  month: string;
  rows: UsageRow[];
  several: boolean;
}) {
  const tr = useT();
  return (
    <section className="bot-box" aria-label={tr('connections.usage')}>
      <h2>{tr('connections.usageInMonth', { month: monthLabel(tr, month) })}</h2>
      {rows.length === 0 ? (
        <p className="muted">{tr('connections.noUsageThisMonth')}</p>
      ) : (
        <div className="scroll-x">
          <table>
            <thead>
              <tr>
                {several && <th>{tr('common.workspace')}</th>}
                <th>{tr('common.connection')}</th>
                <th>{tr('connections.calls')}</th>
                <th>{tr('connections.inputTokens')}</th>
                <th>{tr('connections.outputTokens')}</th>
                <th>{tr('connections.ofTheLimit')}</th>
                <th>{tr('connections.transcribedAudio')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.workspaceId}:${r.connectionId ?? '-'}`}>
                  {several && <td data-label={tr('common.workspace')}>{r.workspaceName}</td>}
                  <td data-label={tr('common.connection')}>
                    {r.connectionName ??
                      tr(
                        r.connectionId
                          ? 'connections.connectionNoLongerAvailable'
                          : 'connections.deletedConnection',
                      )}
                  </td>
                  <td data-label={tr('connections.calls')}>{formatTokens(tr, r.calls)}</td>
                  <td data-label={tr('connections.input')}>{formatTokens(tr, r.promptTokens)}</td>
                  <td data-label={tr('connections.output')}>
                    {formatTokens(tr, r.completionTokens)}
                  </td>
                  <td data-label={tr('connections.ofTheLimit')}>
                    {r.budget === null
                      ? '-'
                      : tr('connections.formattokensOfFormattokens2', {
                          formatTokens: formatTokens(tr, r.promptTokens + r.completionTokens),
                          formatTokens2: formatTokens(tr, r.budget),
                        })}
                  </td>
                  <td data-label={tr('connections.transcribedAudio')}>
                    {r.audioSeconds > 0 || r.audioLimitMinutes !== null
                      ? tr('connections.minutesusedOfAudiolimitminutesMin', {
                          minutesUsed: minutesUsed(r.audioSeconds),
                          audioLimitMinutes: r.audioLimitMinutes ?? '-',
                        })
                      : '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
