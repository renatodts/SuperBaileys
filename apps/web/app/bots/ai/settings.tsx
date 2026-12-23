'use client';

import { Modal, Switch } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import type { AiAgentItem } from '../../../lib/ai';
import { api } from '../../../lib/client';
import { toolName } from '../../../lib/server-text';
import { useT } from '../../i18n';

/**
 * "Settings" of the AI agents of one company: "AI autofill" (34-ai-extra-tools criterion 9), the
 * company's permission, and under it which agents have a tool on that uses it, because one without
 * the other does nothing (96-global-tool-defaults, "Settings of the agents").
 */
export function AgentSettings({
  companyId,
  agents,
  onClose,
}: {
  companyId: string;
  /** Null while they load. */
  agents: AiAgentItem[] | null;
  onClose: () => void;
}) {
  const tr = useT();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<{ enabled: boolean }>(`/companies/${companyId}/ai-autofill`)
      .then((r) => {
        if (live) setEnabled(r.enabled);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [companyId]);

  // "Saved." only after the api answered OK
  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ enabled: boolean }>(`/companies/${companyId}/ai-autofill`, {
        method: 'PUT',
        body: { enabled: next },
      });
      setEnabled(r.enabled);
      setNotice(tr('common.saved'));
    } catch {
      setError(tr('common.couldntSave'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      label={tr('ai.agentSettings')}
      title={tr('ai.agentSettings')}
      onClose={onClose}
      footer={
        <button type="button" onClick={onClose}>
          {tr('common.close')}
        </button>
      }
    >
      {failed ? (
        <p className="error">{tr('ai.couldntLoadTheAutofillSetting')}</p>
      ) : (
        <div className="agent-settings">
          <Switch
            className="tool-row"
            label={<b>{tr('ai.aiAutofill')}</b>}
            description={tr('ai.letsTheAgentsFillContacts')}
            checked={enabled ?? false}
            busy={busy}
            disabled={enabled === null}
            onChange={(next) => void toggle(next)}
          />
          {notice && (
            <span className="notice" role="status">
              {notice}
            </span>
          )}
          {error && (
            <span className="error" role="alert">
              {error}
            </span>
          )}
          {enabled !== null && agents && agents.length > 0 && (
            <section className="tool-group" aria-label={tr('ai.whoFills')}>
              <h3>{tr('ai.whoFills')}</h3>
              <p className="muted">
                {tr(enabled ? 'ai.eachAgentNeedsItsTools' : 'ai.noAgentFillsUntil')}
              </p>
              <div className="tool-list">
                {agents.map((a) => {
                  const ready = a.autofillTools.length > 0;
                  const fills = enabled && ready;
                  const state = tr(
                    fills ? 'ai.fillsContacts' : ready ? 'ai.fillPaused' : 'ai.doesntFill',
                  );
                  return (
                    <div key={a.id} className="tool-line">
                      <div className="tool-text">
                        <b>{a.name}</b>
                        {(ready || a.autofillMissing.length === 0) && (
                          <span className="ui-switch-desc">
                            {a.autofillTools.map((id) => toolName(tr, { id })).join(', ') ||
                              tr('ai.noToolOn')}
                          </span>
                        )}
                        {a.autofillMissing.map((m) => (
                          <span key={m} className="tool-origin warn">
                            {tr(m === 'fields' ? 'ai.pickTheFields' : 'ai.pickTheTags')}
                          </span>
                        ))}
                      </div>
                      <div className="tool-state">
                        <span className={fills ? 'badge' : 'badge neutral'}>{state}</span>
                      </div>
                      <a
                        href={`/bots/ai/${a.id}?tab=tools`}
                        aria-label={tr('ai.toolsOfName', { name: a.name })}
                      >
                        {tr('ai.seeTools')}
                      </a>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}
    </Modal>
  );
}
