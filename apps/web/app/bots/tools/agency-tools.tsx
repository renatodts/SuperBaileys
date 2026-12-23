'use client';

import { Skeleton, Switch } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { api } from '../../../lib/client';
import { type AgencyToolItem, setHiddenItem } from '../../../lib/mcp';
import { toolAbout, toolName, toolReason } from '../../../lib/server-text';
import { useT } from '../../i18n';
import { ToolBones } from '../../skeletons';
import { ErrorLine } from '../../ui';

/**
 * "Default tools" for the whole agency (35-mcp-servers criterion 25): a master hides a default
 * tool from every company and agent of the agency. Agency-wide, so it is not on each agent's
 * page.
 */
export function AgencyTools() {
  const tr = useT();
  const [items, setItems] = useState<AgencyToolItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AgencyToolItem[]>('/agency-ai-hidden/tools')
      .then(setItems)
      .catch(() => setFailed(true));
  }, []);

  // the box follows the api: it changes only after the save answered OK (38 criterion 2)
  async function toggle(id: string, show: boolean) {
    setBusy(id);
    setError(null);
    try {
      const h = await setHiddenItem(api, 'tools', id, !show);
      setItems((prev) => prev?.map((t) => ({ ...t, hidden: h.tools.includes(t.id) })) ?? prev);
    } catch {
      setError(tr('common.couldntSaveTryAgain'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section
      className="bot-box agency-tools"
      aria-label={tr('connections.defaultToolsOfTheAgency')}
    >
      <h2>{tr('common.defaultTools')}</h2>
      <p className="muted">{tr('connections.chooseTheDefaultToolsThatThe')}</p>
      <ErrorLine error={failed ? tr('connections.couldntLoadTheTools') : null} />
      {!failed && !items && (
        <Skeleton>
          <ToolBones n={5} />
        </Skeleton>
      )}
      {items && (
        <div className="tool-list">
          {items.map((t) => (
            <Switch
              key={t.id}
              className="tool-row"
              label={<b>{toolName(tr, t)}</b>}
              description={
                <>
                  {toolAbout(tr, t)}
                  {t.reason ? (
                    <span className="tool-reason warn">
                      {tr('ai.unavailable')}: {toolReason(tr, t)}
                    </span>
                  ) : (
                    <span className="tool-reason">
                      {tr('connections.globalDefaultState', {
                        state: t.globalOn ? tr('ai.enabled') : tr('ai.disabled'),
                      })}
                    </span>
                  )}
                </>
              }
              checked={!t.hidden}
              busy={busy !== null}
              onChange={(on) => void toggle(t.id, on)}
            />
          ))}
        </div>
      )}
      <ErrorLine error={error} />
    </section>
  );
}
