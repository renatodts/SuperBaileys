'use client';

import { useState } from 'react';
import { ApiError } from '../lib/client';
import { numberText } from '../lib/dates';
import {
  SKILL_CONTENT_MAX,
  SKILL_NAME_MAX,
  SKILL_WHEN_MAX,
  type SkillDraft,
  skillErrorText,
} from '../lib/skills';
import { FormDialog } from './form-dialog';
import { useT } from './i18n';
import { Hint } from './ui';

// The skill editor of Bots › Skills and Platform › AI (18-ai-tools criteria 21, 28, 35): "Name",
// "When to use" and "Content" with a counter.

export function SkillForm({
  title,
  initial,
  onSave,
  onClose,
}: {
  title: string;
  initial: SkillDraft;
  onSave: (d: SkillDraft) => Promise<void>;
  onClose: () => void;
}) {
  const tr = useT();
  const [draft, setDraft] = useState(initial);

  async function submit() {
    try {
      await onSave(draft);
      return null;
    } catch (err) {
      return skillErrorText(tr, err instanceof ApiError ? err.code : undefined);
    }
  }

  const set = (p: Partial<SkillDraft>) => setDraft((d) => ({ ...d, ...p }));
  return (
    <FormDialog title={title} size="wide" onSave={submit} onClose={onClose}>
      <label>
        {tr('common.name')}
        <input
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
          className="skill-text"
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
    </FormDialog>
  );
}
