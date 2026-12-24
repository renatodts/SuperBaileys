'use client';

import { Skeleton, Switch, useToast } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { api } from '../../../lib/client';
import { type HiddenToolItem, setHiddenItem } from '../../../lib/mcp';
import { toolAbout, toolName, toolReason } from '../../../lib/server-text';
import { useT } from '../../i18n';
import { ToolBones } from '../../skeletons';
import { ErrorLine } from '../../ui';

/**
 * "Default tools" of a workspace (35-mcp-servers criterion 25): its admins hide a default tool from
 * every agent of it. For all its agents, so it is not on each agent's page.
 */
export function OfferedTools({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const [items, setItems] = useState<HiddenToolItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const setError = useToast('error');
  const say = useToast('success');

  useEffect(() => {
    if (!workspaceId) return;
    api<HiddenToolItem[]>(`/workspaces/${workspaceId}/ai-hidden/tools`)
      .then(setItems)
      .catch(() => setFailed(true));
  }, [workspaceId]);

  // the box follows the api: it changes only after the save answered OK (38 criterion 2)
  async function toggle(id: string, show: boolean) {
    setBusy(id);
    setError(null);
    say(null);
    try {
      const h = await setHiddenItem(api, workspaceId, 'tools', id, !show);
      setItems((prev) => prev?.map((t) => ({ ...t, hidden: h.tools.includes(t.id) })) ?? prev);
      say(tr('common.saved'));
    } catch {
      setError(tr('common.couldntSaveTryAgain'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="bot-box offered" aria-label={tr('connections.defaultToolsOfTheWorkspace')}>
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
    </section>
  );
}
