'use client';

import { Card, ChipsInput, Switch } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { CRM_TOOL_IDS, pickedChips, type ToolItem } from '../../../../lib/ai';
import { api } from '../../../../lib/client';
import type { FieldDef, TagDef } from '../../../../lib/crm';
import type { McpPick } from '../../../../lib/mcp';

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
  isMaster,
  value,
  onChange,
}: {
  companyId: string;
  /** Masters get a link to the agency's default tools panel (38 criterion 4). */
  isMaster: boolean;
  value: ToolChoice;
  onChange: (v: ToolChoice) => void;
}) {
  const [catalog, setCatalog] = useState<ToolItem[] | null>(null);
  const [fields, setFields] = useState<FieldDef[]>([]);
  const [tags, setTags] = useState<TagDef[]>([]);
  const [skills, setSkills] = useState<SkillList>({ skills: [], global: [] });
  const [failed, setFailed] = useState(false);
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
  const fieldChoices = [
    { id: 'nome', label: 'Nome' },
    ...fields.map((f) => ({ id: f.key, label: f.label })),
  ];
  const tagChoices = tags.map((t) => ({ id: t.id, label: t.name }));

  return (
    <>
      <Card
        title="Ferramentas"
        className="agent-card agent-tools"
        description="Ligue o que o agente pode fazer durante a conversa."
      >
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
                  <Switch
                    key={t.id}
                    className={`tool-row${t.available ? '' : ' unavailable'}`}
                    label={<b>{t.label}</b>}
                    description={
                      <>
                        {t.about}
                        {!t.available && (
                          <span className="tool-reason">
                            {t.reason}
                            {t.hidden && isMaster && (
                              <>
                                {' · '}
                                <a href="/bots/connections">Mostrar em Conexões de IA</a>
                              </>
                            )}
                          </span>
                        )}
                      </>
                    }
                    checked={on}
                    disabled={!t.available && !on}
                    onChange={(next) =>
                      onChange({ ...value, tools: toggle(value.tools, t.id, next) })
                    }
                  />
                );
              })}
          </fieldset>
        ))}
        {usesFields && (
          <div className="tool-group">
            <span className="tool-group-title" id="ai-crm-fields">
              Campos que a IA pode ler e salvar
            </span>
            <ChipsInput
              label="Campos que a IA pode ler e salvar"
              describedBy="ai-crm-fields"
              placeholder="Buscar campo"
              restricted
              suggestions={fieldChoices}
              items={pickedChips(fieldChoices, value.crm.fields)}
              onChange={(items) =>
                onChange({
                  ...value,
                  crm: { ...value.crm, fields: items.flatMap((c) => (c.id ? [c.id] : [])) },
                })
              }
            />
          </div>
        )}
        {usesTags && (
          <div className="tool-group">
            <span className="tool-group-title">Etiquetas que a IA pode usar</span>
            {tags.length === 0 ? (
              <p className="muted">A empresa ainda não tem etiquetas.</p>
            ) : (
              <ChipsInput
                label="Etiquetas que a IA pode usar"
                placeholder="Buscar etiqueta"
                restricted
                suggestions={tagChoices}
                items={pickedChips(tagChoices, value.crm.tags)}
                onChange={(items) =>
                  onChange({
                    ...value,
                    crm: { ...value.crm, tags: items.flatMap((c) => (c.id ? [c.id] : [])) },
                  })
                }
              />
            )}
          </div>
        )}
        {crmOn && (
          <p className="muted">
            A IA não lê valores de negócios, não apaga dados e não marca negócios como ganhos ou
            perdidos.
          </p>
        )}
      </Card>
      <Card
        title="Skills"
        className="agent-card agent-skills"
        description={`Ligue as skills que o agente pode consultar, até ${SKILLS_MAX}.`}
      >
        {allSkills.length === 0 && (
          <p className="muted">
            Nenhuma skill ainda. Crie na aba <a href="/bots/skills">Skills</a>.
          </p>
        )}
        {allSkills.map((s) => {
          const on = ticked.has(s.id);
          return (
            <Switch
              key={s.id}
              className="tool-row"
              label={
                <>
                  <b>{s.name}</b>
                  {s.global && <span className="chip">global</span>}
                </>
              }
              description={s.when}
              checked={on}
              disabled={!on && ticked.size >= SKILLS_MAX}
              onChange={(next) =>
                onChange({ ...value, skillIds: toggle(value.skillIds, s.id, next) })
              }
            />
          );
        })}
      </Card>
    </>
  );
}
