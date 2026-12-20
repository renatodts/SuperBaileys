'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/client';
import {
  SKILL_CONTENT_MAX,
  SKILL_NAME_MAX,
  SKILL_WHEN_MAX,
  type SkillDraft,
  skillErrorText,
} from '../lib/skills';
import { ErrorLine } from './ui';

// The skill editor of Bots › Skills and Admin › IA (18-ai-tools criteria 21, 28, 35): "Nome",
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
      setError(skillErrorText(err instanceof ApiError ? err.code : undefined));
    } finally {
      setSaving(false);
    }
  }

  const set = (p: Partial<SkillDraft>) => setDraft((d) => ({ ...d, ...p }));
  return (
    <form className="bot-box skill-form" onSubmit={submit} aria-label={title}>
      <h2>{title}</h2>
      <label>
        Nome
        <input
          ref={nameRef}
          value={draft.name}
          maxLength={SKILL_NAME_MAX}
          onChange={(e) => set({ name: e.target.value })}
          placeholder="Ex.: Política de entrega"
          required
        />
      </label>
      <label>
        Quando usar
        <input
          value={draft.when}
          maxLength={SKILL_WHEN_MAX}
          onChange={(e) => set({ when: e.target.value })}
          placeholder="Ex.: quando o cliente perguntar sobre prazo ou frete"
          required
        />
      </label>
      <label>
        Conteúdo (Markdown)
        <textarea
          value={draft.content}
          maxLength={SKILL_CONTENT_MAX}
          rows={12}
          onChange={(e) => set({ content: e.target.value })}
          required
        />
        <span className="muted counter" aria-live="polite">
          {draft.content.length.toLocaleString('pt-BR')} /{' '}
          {SKILL_CONTENT_MAX.toLocaleString('pt-BR')}
        </span>
      </label>
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="submit" className="primary">
          {saving ? 'Salvando…' : 'Salvar'}
        </button>
        <button type="button" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
