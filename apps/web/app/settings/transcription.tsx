'use client';

import { Bone, Fields, Skeleton, Switch, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import type { ConnectionChoice } from '../../lib/ai';
import { ApiError, api } from '../../lib/client';
import { aiConnectionsHref } from '../../lib/settings';
import {
  minutesUsed,
  servesTranscription,
  suggestedModel,
  transcriptionErrorText,
} from '../../lib/transcription';
import { ConnectionOptions } from '../connection-options';
import { useT } from '../i18n';
import { ModelField, useModels } from '../model-field';
import { FieldBones } from '../skeletons';
import { ErrorLine, Hint } from '../ui';
import { Icon } from '../visual';

interface Setting {
  workspaceId: string;
  enabled: boolean;
  connectionId: string | null;
  model: string;
  usedSeconds: number;
  limitMinutes: number | null;
}

interface Draft {
  enabled: boolean;
  connectionId: string;
  model: string;
}

/** Settings › AI connections › Audio transcription (27-audio-transcription criteria 1, 2, 25). */
export function TranscriptionSettings({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const [connections, setConnections] = useState<ConnectionChoice[] | null>(null);
  const [setting, setSetting] = useState<Setting | null>(null);
  const [draft, setDraft] = useState<Draft>({ enabled: false, connectionId: '', model: '' });
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setNotice = useToast('success');
  const [busy, setBusy] = useState(false);
  const list = useModels(draft.connectionId || null);

  const load = useCallback(async () => {
    try {
      const [list, s] = await Promise.all([
        api<ConnectionChoice[]>(`/ai-connections?workspaceId=${workspaceId}`),
        api<Setting>(`/workspaces/${workspaceId}/transcription`),
      ]);
      setConnections(list);
      setSetting(s);
      // no saved choice shows "None" (46-aiconn-delete criterion 7)
      const connectionId = s.connectionId ?? '';
      const preset = list.find((c) => c.id === connectionId)?.preset ?? '';
      setDraft({
        enabled: s.enabled,
        connectionId,
        model: s.model && s.model !== '-' ? s.model : suggestedModel(preset),
      });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [workspaceId]);

  useEffect(() => {
    setNotice(null);
    void load();
  }, [load, setNotice]);

  async function save() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await api<Setting>(`/workspaces/${workspaceId}/transcription`, {
        method: 'PUT',
        body: {
          enabled: draft.enabled,
          connectionId: draft.connectionId || null,
          model: draft.model,
        },
      });
      setSetting(saved);
      // only after the api said OK (ui-guidelines)
      setNotice(tr('common.saved'));
    } catch (err) {
      setError(transcriptionErrorText(tr, err instanceof ApiError ? err.code : undefined));
    } finally {
      setBusy(false);
    }
  }

  const chosen = connections?.find((c) => c.id === draft.connectionId);
  /** A model is of its provider: the saved one of the saved connection, else what the provider suggests. */
  const modelOf = (c: ConnectionChoice) =>
    c.id === setting?.connectionId && setting.model && setting.model !== '-'
      ? setting.model
      : suggestedModel(c.preset);
  const none = connections !== null && connections.length === 0;

  return (
    <>
      {failed && <ErrorLine error={tr('transcription.couldntLoadTheTranscriptionSettings')} />}
      {!failed && (!connections || !setting) && (
        <section className="bot-box">
          <Skeleton>
            <Fields>
              <span className="ui-switch wide">
                <Bone kind="button" w={38} h={22} />
                <Bone w={130} />
              </span>
              <FieldBones n={2} />
            </Fields>
            <p className="muted">
              <Bone w="70%" />
            </p>
            <div className="row-actions">
              <Bone kind="button" w={90} />
            </div>
          </Skeleton>
        </section>
      )}
      {connections && setting && none && (
        // 48-screen-layout criterion 13: no form without a connection, only the empty state
        <section className="bot-box" aria-label={tr('transcription.audioTranscription')}>
          <p className="empty">
            <Icon name="spark" size={28} />
            <strong>{tr('transcription.noAiConnectionsYet')}</strong>
            <a href={aiConnectionsHref(workspaceId)}>{tr('transcription.addConnection')}</a>
          </p>
        </section>
      )}
      {connections && setting && !none && (
        <section className="bot-box" aria-label={tr('transcription.audioTranscription')}>
          <Fields>
            <Switch
              className="wide"
              label={tr('transcription.transcribeAudio')}
              checked={draft.enabled}
              onChange={(on) => {
                if (!on || draft.connectionId) {
                  setDraft({ ...draft, enabled: on });
                  return;
                }
                // ticked with "None": the first connection that transcribes, else the
                // first one, whose "(doesn't transcribe audio)" note then shows (criterion 8)
                const pick =
                  connections.find((c) => servesTranscription(c.preset)) ?? connections[0];
                if (!pick) return;
                setDraft({
                  enabled: true,
                  connectionId: pick.id,
                  model: modelOf(pick),
                });
              }}
            />
            <label>
              {tr('common.connection')}
              <select
                aria-describedby="transcription-connection-help"
                value={draft.connectionId}
                disabled={none}
                onChange={(e) => {
                  if (!e.target.value) {
                    setDraft({ ...draft, enabled: false, connectionId: '' });
                    return;
                  }
                  const pick = connections.find((c) => c.id === e.target.value);
                  if (pick) setDraft({ ...draft, connectionId: pick.id, model: modelOf(pick) });
                }}
              >
                <option value="">{tr('common.none')}</option>
                <ConnectionOptions
                  of={connections}
                  after={(c) =>
                    servesTranscription(c.preset) ? '' : tr('transcription.doesntTranscribeAudio')
                  }
                />
              </select>
              <Hint id="transcription-connection-help">
                {tr('transcription.theWorkspacesAudioIsSentTo')}
              </Hint>
            </label>
            <ModelField
              use="audio"
              label={tr('common.model')}
              value={draft.model}
              list={list}
              disabled={!draft.connectionId}
              placeholder={tr('transcription.eGWhisperLargeV3Turbo')}
              onChange={(model) => setDraft((d) => ({ ...d, model }))}
            />
          </Fields>
          {chosen && !servesTranscription(chosen.preset) && (
            <p className="muted">{tr('transcription.thisProviderDoesntOfferAudioTranscription')}</p>
          )}
          {setting.limitMinutes !== null && (
            <p className="muted">
              {tr('transcription.usedThisMonthMinutesusedOfLimitminutes', {
                minutesUsed: minutesUsed(setting.usedSeconds),
                limitMinutes: setting.limitMinutes,
              })}
            </p>
          )}
          <ErrorLine error={error} />
          <div className="row-actions">
            <button
              type="button"
              className="primary"
              disabled={busy || none}
              onClick={() => void save()}
            >
              {tr('common.save')}
            </button>
          </div>
        </section>
      )}
    </>
  );
}
