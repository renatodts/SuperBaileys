'use client';

import { useEffect, useState } from 'react';
import { CRM_TOOL_IDS, type ToolItem } from '../../../../lib/ai';
import { api } from '../../../../lib/client';
import type { FieldDef, TagDef } from '../../../../lib/crm';
import { type HiddenLists, type McpPick, setHiddenItem } from '../../../../lib/mcp';
import { ErrorLine } from '../../../ui';

// The agent's "Ferramentas", "Campos que a IA pode ler e salvar", "Etiquetas que a IA pode usar"
// and "Skills" (18-ai-tools criteria 1, 2, 13a, 23). Rules stay in the api; this only picks.

export interface ToolChoice {
  tools: string[];
  crm: { fields: string[]; tags: string[] };
  skillIds: string[];
  /** 35-mcp-servers criterion 12. */
  mcpTools: McpPick[];
}

interface SkillOption {
  id: string;
  name: string;
  when: string;
}

interface SkillList {
  skills: SkillOption[];
  global: SkillOption[];
}

const FIELD_TOOLS = ['ler_contato', 'salvar_campo'];
const TAG_TOOLS = ['ler_contato', 'adicionar_etiqueta', 'remover_etiqueta'];
export const SKILLS_MAX = 20;

const toggle = (list: string[], id: string, on: boolean) =>
  on ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id);

export function AgentTools({
  companyId,
  value,
  onChange,
}: {
  companyId: string;
  value: ToolChoice;
  onChange: (v: ToolChoice) => void;
}) {
  const [catalog, setCatalog] = useState<ToolItem[] | null>(null);
  const [fields, setFields] = useState<FieldDef[]>([]);
  const [tags, setTags] = useState<TagDef[]>([]);
  const [skills, setSkills] = useState<SkillList>({ skills: [], global: [] });
  const [failed, setFailed] = useState(false);
  // masters may hide a default tool for the whole agency (35-mcp-servers criterion 25)
  const [hidden, setHidden] = useState<HiddenLists | null>(null);
  const [hideError, setHideError] = useState<string | null>(null);

  useEffect(() => {
    api<HiddenLists>('/agency-ai-hidden')
      .then(setHidden)
      .catch(() => setHidden(null));
  }, []);

  async function hideTool(id: string, hide: boolean) {
    setHideError(null);
    try {
      setHidden(await setHiddenItem(api, 'tools', id, hide));
      setCatalog(await api<ToolItem[]>(`/ai-tools?companyId=${companyId}`));
    } catch {
      setHideError('Não foi possível mudar a ferramenta para a agência.');
    }
  }

  useEffect(() => {
    Promise.all([
      api<ToolItem[]>(`/ai-tools?companyId=${companyId}`),
      api<FieldDef[]>(`/custom-fields?companyId=${companyId}`).catch(() => [] as FieldDef[]),
      api<TagDef[]>(`/tags?companyId=${companyId}`).catch(() => [] as TagDef[]),
      api<SkillList>(`/ai-skills?companyId=${companyId}`).catch(() => ({ skills: [], global: [] })),
    ])
      .then(([c, f, t, s]) => {
        setCatalog(c);
        setFields(f);
        setTags(t);
        setSkills(s);
      })
      .catch(() => setFailed(true));
  }, [companyId]);

  if (failed) return <p className="muted">Não foi possível carregar as ferramentas.</p>;
  if (!catalog) return <p className="muted">Carregando ferramentas…</p>;

  const groups: { id: 'crm' | 'default'; title: string }[] = [
    { id: 'crm', title: 'CRM e vendas' },
    { id: 'default', title: 'Ferramentas padrão' },
  ];
  const ticks = new Set(value.tools);
  const usesFields = FIELD_TOOLS.some((t) => ticks.has(t));
  const usesTags = TAG_TOOLS.some((t) => ticks.has(t));
  const allSkills = [
    ...skills.skills.map((s) => ({ ...s, global: false })),
    ...skills.global.map((s) => ({ ...s, global: true })),
  ];
  const ticked = new Set(value.skillIds);
  const crmOn = CRM_TOOL_IDS.some((t) => ticks.has(t));

  return (
    <>
      <section className="bot-box agent-tools" aria-label="Ferramentas">
        <h2>Ferramentas</h2>
        <p className="muted">
          O agente só usa o que estiver marcado. As de CRM agem apenas no contato da conversa.
        </p>
        <p className="muted">
          Áudios: quando a Transcrição estiver ligada em Bots › Transcrição, o agente lê o que o
          cliente disse nos áudios.
        </p>
        {groups.map((g) => (
          <fieldset key={g.id} className="tool-group">
            <legend>{g.title}</legend>
            {catalog
              .filter((t) => t.group === g.id)
              .map((t) => {
                const on = ticks.has(t.id);
                return (
                  <label key={t.id} className={`tool-row${t.available ? '' : ' unavailable'}`}>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={!t.available && !on}
                      onChange={(e) =>
                        onChange({ ...value, tools: toggle(value.tools, t.id, e.target.checked) })
                      }
                    />
                    <span>
                      <b>{t.label}</b>
                      <span className="muted"> · {t.about}</span>
                      {!t.available && <span className="tool-reason">{t.reason}</span>}
                      {hidden && g.id === 'default' && (
                        <button
                          type="button"
                          className="link tool-hide"
                          onClick={(e) => {
                            e.preventDefault();
                            void hideTool(t.id, !hidden.tools.includes(t.id));
                          }}
                        >
                          {hidden.tools.includes(t.id)
                            ? 'Mostrar para a agência'
                            : 'Esconder da agência'}
                        </button>
                      )}
                    </span>
                  </label>
                );
              })}
          </fieldset>
        ))}
        <ErrorLine error={hideError} />
        {usesFields && (
          <fieldset className="tool-group">
            <legend>Campos que a IA pode ler e salvar</legend>
            {[{ key: 'nome', label: 'Nome' }, ...fields].map((f) => (
              <label key={f.key} className="tool-row">
                <input
                  type="checkbox"
                  checked={value.crm.fields.includes(f.key)}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      crm: {
                        ...value.crm,
                        fields: toggle(value.crm.fields, f.key, e.target.checked),
                      },
                    })
                  }
                />
                <span>{f.label}</span>
              </label>
            ))}
          </fieldset>
        )}
        {usesTags && (
          <fieldset className="tool-group">
            <legend>Etiquetas que a IA pode usar</legend>
            {tags.length === 0 && <p className="muted">A empresa ainda não tem etiquetas.</p>}
            {tags.map((t) => (
              <label key={t.id} className="tool-row">
                <input
                  type="checkbox"
                  checked={value.crm.tags.includes(t.id)}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      crm: { ...value.crm, tags: toggle(value.crm.tags, t.id, e.target.checked) },
                    })
                  }
                />
                <span>{t.name}</span>
              </label>
            ))}
          </fieldset>
        )}
        {crmOn && (
          <p className="muted">
            A IA não lê valores de negócios, não apaga dados e não marca negócios como ganhos ou
            perdidos.
          </p>
        )}
      </section>
      <section className="bot-box agent-skills" aria-label="Skills">
        <h2>Skills</h2>
        <p className="muted">
          O agente vê o nome e o "quando usar" de cada skill marcada e carrega o conteúdo só quando
          precisa. Até {SKILLS_MAX}.
        </p>
        {allSkills.length === 0 && (
          <p className="muted">
            Nenhuma skill ainda. Crie na aba <a href="/bots/skills">Skills</a>.
          </p>
        )}
        {allSkills.map((s) => {
          const on = ticked.has(s.id);
          return (
            <label key={s.id} className="tool-row">
              <input
                type="checkbox"
                checked={on}
                disabled={!on && ticked.size >= SKILLS_MAX}
                onChange={(e) =>
                  onChange({ ...value, skillIds: toggle(value.skillIds, s.id, e.target.checked) })
                }
              />
              <span>
                <b>{s.name}</b>
                {s.global && <span className="chip">global</span>}
                <span className="muted"> · {s.when}</span>
              </span>
            </label>
          );
        })}
      </section>
    </>
  );
}
