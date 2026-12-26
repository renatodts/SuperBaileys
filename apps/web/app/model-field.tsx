'use client';

import { ComboBox } from '@superbaileys/ui';
import { useCallback, useEffect, useId, useState } from 'react';
import { aiErrorText } from '../lib/ai';
import { ApiError, api } from '../lib/client';
import { type ModelUse, modelGroups, modelsFor, offTheList, sameModel } from '../lib/models';
import { useT } from './i18n';
import { Hint } from './ui';

interface Answer {
  /** What was asked: an answer about another connection is never shown. */
  path: string;
  models: string[];
  images: string[] | null;
  embeddings: string[] | null;
  /** The code of the refusal; null when the list came. */
  failed: string | null;
}

export interface ModelList {
  models: string[];
  /** The ones the provider says accept images; null when it does not say, or is not known yet. */
  images: string[] | null;
  /** The ones the provider says make embeddings; null when it was asked and did not answer. */
  embeddings: string[] | null;
  loading: boolean;
  failed: string | null;
  /** Asks again after a failure. */
  retry: () => void;
}

/** The models of a connection, read when it is chosen; `null` for none. */
export function useModels(connectionId: string | null, platform = false): ModelList {
  const path = connectionId
    ? `${platform ? '/admin/ai/connections' : '/ai-connections'}/${connectionId}/models`
    : null;
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [tries, setTries] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tries` asks again
  useEffect(() => {
    if (!path) return;
    let gone = false;
    const say = (a: Partial<Answer>) => {
      if (!gone) setAnswer({ path, models: [], images: null, embeddings: [], failed: null, ...a });
    };
    api<
      | { ok: true; models: string[]; images: string[] | null; embeddings: string[] | null }
      | { ok: false; code: string }
    >(path).then(
      (r) =>
        say(
          r.ok
            ? { models: r.models, images: r.images, embeddings: r.embeddings }
            : { failed: r.code },
        ),
      (err) => say({ failed: (err instanceof ApiError && err.code) || 'unknown' }),
    );
    return () => {
      gone = true;
    };
  }, [path, tries]);
  const now = answer?.path === path ? answer : null;
  const retry = useCallback(() => {
    setAnswer(null);
    setTries((n) => n + 1);
  }, []);
  return {
    models: now?.models ?? [],
    images: now?.images ?? null,
    embeddings: now ? now.embeddings : [],
    loading: path !== null && !now,
    failed: now?.failed ?? null,
    retry,
  };
}

/** The help waits this long after the list closes: a press on "Save" that closed it still lands on "Save". */
const SETTLE_MS = 400;

/** A model of an AI connection, picked from its list or typed. One line of help, the most urgent. */
export function ModelField({
  label,
  value,
  onChange,
  list,
  use,
  placeholder,
  help,
  none,
  wide,
  disabled,
  plain = false,
}: {
  label: string;
  value: string;
  onChange: (model: string) => void;
  list: ModelList;
  use: ModelUse;
  placeholder?: string;
  /** Shown when nothing is wrong. */
  help?: string;
  /** Said in place of `help`, and of an empty list, when the connection has no model of this use. */
  none?: string | undefined;
  wide?: boolean;
  disabled?: boolean;
  /** A text box alone: there is no list to ask for yet. */
  plain?: boolean;
}) {
  const tr = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [settled, setSettled] = useState(true);
  useEffect(() => {
    if (open) {
      setSettled(false);
      return;
    }
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [open]);

  // the provider answered, but not the question of which models make embeddings
  const unsaid =
    use === 'embedding' && list.embeddings === null && modelsFor(list, use).length === 0;
  const failure =
    list.failed === null
      ? unsaid
        ? tr('ai.couldntListThisConnectionsModels')
        : null
      : list.failed === 'models_rate_limited'
        ? aiErrorText(tr, list.failed)
        : tr('ai.couldntListThisConnectionsModels');
  const off = !plain && settled && !list.loading && !failure && offTheList(value, list, use);
  const text = failure ?? (off ? tr('ai.modelNotOnTheList') : (none ?? help));
  return (
    <div className={wide ? 'field wide' : 'field'}>
      <label htmlFor={id}>{label}</label>
      {plain ? (
        <input
          id={id}
          value={value}
          maxLength={200}
          placeholder={placeholder}
          disabled={disabled}
          aria-describedby={text ? `${id}-help` : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <ComboBox
          id={id}
          value={value}
          onChange={onChange}
          groups={modelGroups(tr, list, use)}
          same={sameModel}
          listLabel={tr('ai.showModels')}
          empty={(typed) =>
            failure ?? (none ? null : tr(typed ? 'ai.noModelFound' : 'ai.noModelsToShow'))
          }
          loading={list.loading}
          onOpenChange={(on) => {
            setOpen(on);
            if (on && (list.failed || unsaid)) list.retry();
          }}
          maxLength={200}
          placeholder={none ? undefined : placeholder}
          disabled={disabled}
          describedBy={text ? `${id}-help` : undefined}
        />
      )}
      {text && <Hint id={`${id}-help`}>{text}</Hint>}
    </div>
  );
}
