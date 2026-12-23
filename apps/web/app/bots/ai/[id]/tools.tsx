'use client';

import { Card, ChipsInput, Switch } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { CRM_TOOL_IDS, pickedChips, type ToolItem } from '../../../../lib/ai';
import { api } from '../../../../lib/client';
import type { FieldDef, TagDef } from '../../../../lib/crm';
import type { McpPick } from '../../../../lib/mcp';
import { toolAbout, toolName, toolReason } from '../../../../lib/server-text';
import { rich, useT } from '../../../i18n';

// The agent's "Ferramentas", "Campos que a IA pode ler e salvar", "Etiquetas que a IA pode usar"
// and "Skills" (18-ai-tools criteria 1, 2, 13a, 23). Rules stay in the api; this only picks.

export interface ToolChoice {
  tools: string[];
  crm: { fields: string[]; tags: string[]; dealFields: string[] };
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
const DEAL_TOOLS = ['criar_negocio', 'mover_negocio'];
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
  const tr = useT();
  const [catalog, setCatalog] = useState<ToolItem[] | null>(null);
  const [fields, setFields] = useState<FieldDef[]>([]);
  const [dealFields, setDealFields] = useState<FieldDef[]>([]);
  const [tags, setTags] = useState<TagDef[]>([]);
  const [skills, setSkills] = useState<SkillList>({ skills: [], global: [] });
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    Promise.all([
      api<ToolItem[]>(`/ai-tools?companyId=${companyId}`),
      api<FieldDef[]>(`/custom-fields?companyId=${companyId}`).catch(() => [] as FieldDef[]),
      api<TagDef[]>(`/tags?companyId=${companyId}`).catch(() => [] as TagDef[]),
      api<SkillList>(`/ai-skills?companyId=${companyId}`).catch(() => ({ skills: [], global: [] })),
      api<FieldDef[]>(`/deal-fields?companyId=${companyId}`).catch(() => [] as FieldDef[]),
    ])
      .then(([c, f, t, s, d]) => {
        setDealFields(d);
        setCatalog(c);
        setFields(f);
        setTags(t);
        setSkills(s);
      })
      .catch(() => setFailed(true));
  }, [companyId]);

  if (failed) return <p className="muted">{tr('ai.couldntLoadTheTools')}</p>;
  if (!catalog) return <p className="muted">{tr('ai.loadingTools')}</p>;

  const groups: { id: 'crm' | 'default'; title: string }[] = [
    { id: 'crm', title: tr('ai.crmAndSales') },
    { id: 'default', title: tr('common.defaultTools') },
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
    { id: 'nome', label: tr('common.name') },
    ...fields.map((f) => ({ id: f.key, label: f.label })),
  ];
  const dealChoices = [
    { id: '$owner', label: tr('ai.dealOwner') },
    { id: '$closeOn', label: tr('ai.dealCloseOn') },
    ...dealFields.map((f) => ({ id: f.key, label: f.label })),
  ];
  const usesDeals = DEAL_TOOLS.some((t) => ticks.has(t));
  const tagChoices = tags.map((t) => ({ id: t.id, label: t.name }));

  return (
    <>
      <Card
        title={tr('ai.tools')}
        className="agent-card agent-tools"
        description={tr('ai.turnOnWhatTheAgentCan')}
      >
        <p className="muted">{tr('ai.audioWhenTranscriptionIsOnIn')}</p>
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
                    label={<b>{toolName(tr, t)}</b>}
                    description={
                      <>
                        {toolAbout(tr, t)}
                        {!t.available && (
                          <span className="tool-reason">
                            {toolReason(tr, t)}
                            {t.hidden && isMaster && (
                              <>
                                {' · '}
                                <a href="/bots/connections">{tr('ai.showInAiConnections')}</a>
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
              {tr('ai.fieldsTheAiCanReadAnd')}
            </span>
            <ChipsInput
              label={tr('ai.fieldsTheAiCanReadAnd')}
              describedBy="ai-crm-fields"
              placeholder={tr('ai.searchField')}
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
            <span className="tool-group-title">{tr('ai.tagsTheAiCanUse')}</span>
            {tags.length === 0 ? (
              <p className="muted">{tr('ai.theCompanyHasNoTagsYet')}</p>
            ) : (
              <ChipsInput
                label={tr('ai.tagsTheAiCanUse')}
                placeholder={tr('ai.searchTag')}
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
        {usesDeals && (
          <div className="tool-group">
            <span className="tool-group-title">{tr('ai.dealData')}</span>
            <ChipsInput
              label={tr('ai.dealData')}
              placeholder={tr('ai.searchDealData')}
              restricted
              suggestions={dealChoices}
              items={pickedChips(dealChoices, value.crm.dealFields)}
              onChange={(items) =>
                onChange({
                  ...value,
                  crm: { ...value.crm, dealFields: items.flatMap((c) => (c.id ? [c.id] : [])) },
                })
              }
            />
          </div>
        )}
        {crmOn && <p className="muted">{tr('ai.theAiDoesntReadDealValues')}</p>}
      </Card>
      <Card
        title={tr('ai.skills')}
        className="agent-card agent-skills"
        description={tr('ai.turnOnTheSkillsTheAgent', { skillsmax: SKILLS_MAX })}
      >
        {allSkills.length === 0 && (
          <p className="muted">
            {rich(
              tr,
              'ai.noSkillsYetCreateOneIn',
              {},
              { a: (c) => <a href="/bots/skills">{c}</a> },
            )}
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
                  {s.global && <span className="chip">{tr('ai.global')}</span>}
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
