'use client';

import { ChipsInput, chipLabels, chipsOf, FieldGroup, Fields, WithUnit } from '@superbaileys/ui';
import { useState } from 'react';
import {
  aiErrorText,
  type Connection,
  connectionsPath,
  formatTokens,
  lgpdNotice,
  ownAddress,
  type Preset,
  parseBudget,
  presetAddress,
} from '../../lib/ai';
import { ApiError, api } from '../../lib/client';
import { modelUse, offTheList } from '../../lib/models';
import { addressExample, providerName } from '../../lib/server-text';
import { FormDialog } from '../form-dialog';
import { useT } from '../i18n';
import { ModelField, useModels } from '../model-field';
import { Hint } from '../ui';

/** What the api refuses in the fields that are under "More options". */
const OF_MORE = [
  'invalid_url',
  'blocked_url',
  'invalid_model',
  'invalid_image_models',
  'invalid_budget',
  'invalid_audio_minutes',
];

/**
 * Adds or edits a connection of a workspace, or of the platform (`owner` null). In sight are the
 * provider, its name and its key; what most people never change is under "More options".
 */
export function ConnectionForm({
  owner,
  connection,
  presets,
  perWorkspace,
  onSaved,
  onKeyRemoved,
  onClose,
}: {
  owner: string | null;
  /** What is edited; null for a new one. */
  connection: Connection | null;
  presets: Preset[];
  /** The limits are of each of several workspaces. */
  perWorkspace: boolean;
  /** `tryIt`: it is new, or has a new key or address. */
  onSaved: (saved: Connection, how: { added: boolean; tryIt: boolean }) => Promise<void>;
  onKeyRemoved: () => Promise<void>;
  onClose: () => void;
}) {
  const tr = useT();
  const nameOf = (id: string) =>
    id === 'custom' ? '' : (presets.find((p) => p.id === id)?.label ?? '');
  const [preset, setPreset] = useState(connection?.preset ?? 'openai');
  const [name, setName] = useState(connection?.name ?? nameOf('openai'));
  /** Null while the provider's own address is the one. */
  const [address, setAddress] = useState<string | null>(connection?.baseUrl ?? null);
  const [apiKey, setApiKey] = useState('');
  const [defaultModel, setDefaultModel] = useState(connection?.defaultModel ?? '');
  const [imageModels, setImageModels] = useState(connection?.imageModels ?? []);
  const [budget, setBudget] = useState(
    formatTokens(tr, connection?.monthlyTokensPerWorkspace ?? 2_000_000),
  );
  const [audioMinutes, setAudioMinutes] = useState(
    String(connection?.monthlyAudioMinutesPerWorkspace ?? 300),
  );
  const [more, setMore] = useState(false);

  const kind = owner ? 'own' : 'connection';
  const path = connectionsPath(owner);
  const chosen = presets.find((p) => p.id === preset);
  const usual = presetAddress(chosen, owner !== null);
  /** Fixed while it is typed in: the field never moves under the fingers. */
  const inSight = ownAddress(preset) || (connection !== null && connection.baseUrl !== usual);
  /** The list comes from what is saved, so not while the address or the key is another one. */
  const listed =
    connection !== null && apiKey === '' && (address?.trim() || usual) === connection.baseUrl;
  const list = useModels(more && listed ? connection.id : null, owner === null);
  const hasKey = connection !== null && connection.keyState !== 'none';
  const keyHint = connection?.keyState === 'ok' ? connection.keyHint : null;

  function refused(code: string | undefined, body: Record<string, unknown> = {}): string {
    if (code && OF_MORE.includes(code) && !(inSight && code.endsWith('_url'))) setMore(true);
    return aiErrorText(tr, code, body, kind);
  }

  /** The text of what went wrong, or null. */
  async function save(): Promise<string | null> {
    const tokens = parseBudget(tr, budget);
    if (tokens === undefined) return refused('invalid_budget');
    // empty keeps the stored value (27-audio-transcription criterion 25)
    const audio = audioMinutes.trim() === '' ? undefined : parseBudget(tr, audioMinutes);
    if (audioMinutes.trim() !== '' && (audio === undefined || audio > 100_000))
      return refused('invalid_audio_minutes');
    const baseUrl = address?.trim() || usual;
    const body = {
      name,
      baseUrl,
      ...(apiKey ? { apiKey } : {}),
      defaultModel: defaultModel || null,
      monthlyTokensPerWorkspace: tokens,
      imageModels,
      ...(audio === undefined ? {} : { monthlyAudioMinutesPerWorkspace: audio }),
    };
    try {
      const saved = connection
        ? await api<Connection>(`${path}/${connection.id}`, { method: 'PATCH', body })
        : await api<Connection>(path, { method: 'POST', body: { ...body, preset } });
      await onSaved(saved, {
        added: !connection,
        tryIt: !connection || apiKey !== '' || saved.baseUrl !== connection.baseUrl,
      });
      return null;
    } catch (err) {
      return err instanceof ApiError ? refused(err.code, err.body) : refused(undefined);
    }
  }

  async function removeKey(id: string): Promise<string | null> {
    try {
      await api(`${path}/${id}`, { method: 'PATCH', body: { apiKey: null } });
      await onKeyRemoved();
      return null;
    } catch (err) {
      return refused(err instanceof ApiError ? err.code : undefined);
    }
  }

  const addressField = (
    <label className="wide">
      {tr('connections.baseUrl')}
      <input
        aria-describedby="base-url-help"
        value={address ?? usual}
        maxLength={300}
        required={inSight}
        placeholder={addressExample(tr, chosen?.baseUrlHint)}
        onChange={(e) => setAddress(e.target.value)}
      />
      <Hint id="base-url-help">
        {preset === 'cloudflare'
          ? tr('connections.putYourCloudflareAccountIdInside')
          : owner && inSight
            ? tr('connections.useAPublicAddress')
            : preset === 'custom'
              ? tr('connections.itMustBeOpenaiCompatible')
              : tr('connections.alreadyFilledInForThisProvider')}
      </Hint>
    </label>
  );

  return (
    <FormDialog
      title={tr(connection ? 'connections.editConnection' : 'connections.newConnection')}
      size="wide"
      onSave={save}
      onClose={onClose}
      dirty={
        imageModels.join() !== (connection?.imageModels ?? []).join() ||
        defaultModel !== (connection?.defaultModel ?? '')
      }
      apart={
        connection &&
        hasKey && {
          label: tr('connections.removeKey'),
          run: () => removeKey(connection.id),
        }
      }
    >
      <Fields>
        <label>
          {tr('connections.provider')}
          <select
            aria-describedby="provider-help"
            value={preset}
            disabled={connection !== null}
            onChange={(e) => {
              setPreset(e.target.value);
              setAddress(null);
              if (!name || presets.some((p) => p.label === name)) setName(nameOf(e.target.value));
            }}
          >
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {providerName(tr, p)}
              </option>
            ))}
          </select>
          <Hint id="provider-help">{lgpdNotice(tr)}</Hint>
        </label>
        <label>
          {tr('common.name')}
          <input value={name} maxLength={60} required onChange={(e) => setName(e.target.value)} />
        </label>
        {inSight && addressField}
        <label className="wide">
          {tr('connections.apiKey')}
          <input
            aria-describedby={preset === 'cloudflare' || hasKey ? 'api-key-help' : undefined}
            type="password"
            autoComplete="off"
            value={apiKey}
            maxLength={500}
            onChange={(e) => setApiKey(e.target.value)}
          />
          {(preset === 'cloudflare' || hasKey) && (
            <Hint id="api-key-help">
              {hasKey &&
                `${
                  keyHint
                    ? tr('connections.leaveBlankToKeepTheCurrent', { keyHint })
                    : tr('connections.leaveBlankToKeep')
                } `}
              {preset === 'cloudflare' && tr('connections.useAnApiTokenWithThe')}
            </Hint>
          )}
        </label>
      </Fields>
      <details
        className="connection-more"
        open={more}
        onToggle={(e) => setMore(e.currentTarget.open)}
      >
        <summary>{tr('connections.moreOptions')}</summary>
        <div className="stack">
          <Fields>
            {!inSight && addressField}
            <ModelField
              wide
              use="chat"
              label={tr('connections.defaultModel')}
              value={defaultModel}
              list={list}
              plain={!listed}
              help={tr(listed ? 'common.optional' : 'ai.optionalSaveToSeeModels')}
              onChange={setDefaultModel}
            />
            <div className="chips-field wide">
              <span className="field-label">{tr('connections.modelsThatAcceptImages')}</span>
              <ChipsInput
                label={tr('connections.modelsThatAcceptImages')}
                items={chipsOf(imageModels)}
                describedBy="image-models-help"
                {...(listed
                  ? {
                      suggestions: chipsOf(list.models.filter((m) => modelUse(m) === 'chat')),
                      validate: (m: string) =>
                        offTheList(m, list.models, 'chat') ? tr('ai.modelNotOnTheList') : null,
                    }
                  : {})}
                onChange={(items) => setImageModels(chipLabels(items))}
              />
              <Hint id="image-models-help">{tr('connections.theAiAgentsThatUseThese')}</Hint>
            </div>
          </Fields>
          <FieldGroup
            title={tr(
              perWorkspace ? 'connections.monthlyLimitPerWorkspace' : 'connections.monthlyLimit',
            )}
          >
            <Fields>
              <label>
                {tr('connections.monthlyTokenLimitPerWorkspace')}
                <WithUnit unit={tr('connections.unitTokens')}>
                  <input
                    inputMode="numeric"
                    value={budget}
                    onChange={(e) => setBudget(e.target.value)}
                  />
                </WithUnit>
              </label>
              <label>
                {tr('connections.audioMinutesPerWorkspaceAMonth')}
                <WithUnit unit={tr('connections.unitMinutes')}>
                  <input
                    inputMode="numeric"
                    value={audioMinutes}
                    onChange={(e) => setAudioMinutes(e.target.value)}
                  />
                </WithUnit>
              </label>
            </Fields>
          </FieldGroup>
        </div>
      </details>
    </FormDialog>
  );
}
