'use client';

import { Bone, Fields, Skeleton, Switch, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { AI_CONNECTIONS_HREF } from '../../../lib/settings';
import {
  minutesUsed,
  servesTranscription,
  suggestedModel,
  transcriptionErrorText,
} from '../../../lib/transcription';
import type { Me } from '../../../lib/types';
import { useT } from '../../i18n';
import { FieldBones } from '../../skeletons';
import { ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotArea, useBotWorkspace } from '../area';

interface Choice {
  id: string;
  name: string;
  preset: string;
}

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

/** "Bots › Transcription" (27-audio-transcription criteria 1, 2, 25). */
export function TranscriptionSettings({ me }: { me: Me }) {
  const tr = useT();
  const workspace = useBotWorkspace(me);
  const workspaceId = workspace.id;
  const [connections, setConnections] = useState<Choice[] | null>(null);
  const [setting, setSetting] = useState<Setting | null>(null);
  const [draft, setDraft] = useState<Draft>({ enabled: false, connectionId: '', model: '' });
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setNotice = useToast('success');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const [list, s] = await Promise.all([
        api<Choice[]>(`/ai-connections?workspaceId=${workspaceId}`),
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
  const none = connections !== null && connections.length === 0;

  return (
    <BotArea me={me} page="transcription" workspace={workspace}>
      {failed && <ErrorLine error={tr('transcription.couldntLoadTheTranscriptionSettings')} />}
      {!failed && (!connections || !setting) && (
        <section className="bot-box">
          <h2>{tr('transcription.audioTranscription')}</h2>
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
          <h2>{tr('transcription.audioTranscription')}</h2>
          <p className="empty">
            <Icon name="bot" size={28} />
            <strong>{tr('transcription.noAiConnectionsYet')}</strong>
            {me.isSuperAdmin ? (
              <a href={AI_CONNECTIONS_HREF}>{tr('transcription.addConnection')}</a>
            ) : (
              <span className="muted">{tr('ai.askForAnAiConnection')}</span>
            )}
          </p>
        </section>
      )}
      {connections && setting && !none && (
        <section className="bot-box" aria-label={tr('transcription.audioTranscription')}>
          <h2>{tr('transcription.audioTranscription')}</h2>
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
                  model: draft.model || suggestedModel(pick.preset),
                });
              }}
            />
            <label>
              {tr('common.connection')}
              <select
                value={draft.connectionId}
                disabled={none}
                onChange={(e) => {
                  if (!e.target.value) {
                    setDraft({ ...draft, enabled: false, connectionId: '' });
                    return;
                  }
                  const preset = connections.find((c) => c.id === e.target.value)?.preset ?? '';
                  setDraft({
                    ...draft,
                    connectionId: e.target.value,
                    model: draft.model || suggestedModel(preset),
                  });
                }}
              >
                <option value="">{tr('common.none')}</option>
                {connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {servesTranscription(c.preset) ? '' : tr('transcription.doesntTranscribeAudio')}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {tr('common.model')}
              <input
                value={draft.model}
                maxLength={200}
                disabled={none}
                placeholder={tr('transcription.eGWhisperLargeV3Turbo')}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              />
            </label>
          </Fields>
          {chosen && !servesTranscription(chosen.preset) && (
            <p className="muted">{tr('transcription.thisProviderDoesntOfferAudioTranscription')}</p>
          )}
          <p className="muted">{tr('transcription.theWorkspacesAudioIsSentTo')}</p>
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
    </BotArea>
  );
}
