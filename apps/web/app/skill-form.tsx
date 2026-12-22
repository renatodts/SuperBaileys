'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/client';
import { numberText } from '../lib/dates';
import {
  SKILL_CONTENT_MAX,
  SKILL_NAME_MAX,
  SKILL_WHEN_MAX,
  type SkillDraft,
  skillErrorText,
} from '../lib/skills';
import { useT } from './i18n';
import { ErrorLine, Hint } from './ui';

// The skill editor of Bots › Skills and Platform › AI (18-ai-tools criteria 21, 28, 35): "Nome",
// "Quando usar" and "Conteúdo" with a counter. Focus goes to "Nome" on open, not on a phone.

export function SkillForm({
  title,
  initial,
  onSave,
  onCancel,
}: {
  title: string;
  initial: SkillDraft;
  onSave: (d: SkillDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const tr = useT();
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (window.matchMedia?.('(pointer: coarse)').matches) return;
    nameRef.current?.focus();
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
    } catch (err) {
      setError(skillErrorText(tr, err instanceof ApiError ? err.code : undefined));
    } finally {
      setSaving(false);
    }
  }

  const set = (p: Partial<SkillDraft>) => setDraft((d) => ({ ...d, ...p }));
  return (
    <form className="bot-box skill-form" onSubmit={submit} aria-label={title}>
      <h2>{title}</h2>
      <label>
        {tr('common.name')}
        <input
          ref={nameRef}
          value={draft.name}
          maxLength={SKILL_NAME_MAX}
          onChange={(e) => set({ name: e.target.value })}
          placeholder={tr('skills.eGDeliveryPolicy')}
          required
        />
      </label>
      <label>
        {tr('common.whenToUse')}
        <input
          value={draft.when}
          maxLength={SKILL_WHEN_MAX}
          onChange={(e) => set({ when: e.target.value })}
          placeholder={tr('skills.eGWhenTheCustomerAsks')}
          required
        />
      </label>
      <label>
        {tr('skills.content')}
        <textarea
          aria-describedby="skill-content-help"
          value={draft.content}
          maxLength={SKILL_CONTENT_MAX}
          rows={12}
          onChange={(e) => set({ content: e.target.value })}
          required
        />
        <Hint id="skill-content-help">{tr('skills.acceptsMarkdown')}</Hint>
        <span className="muted counter" aria-live="polite">
          {numberText(tr, draft.content.length)} / {numberText(tr, SKILL_CONTENT_MAX)}
        </span>
      </label>
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="submit" className="primary">
          {saving ? tr('common.saving') : tr('common.save')}
        </button>
        <button type="button" onClick={onCancel}>
          {tr('common.cancel')}
        </button>
      </div>
    </form>
  );
}
