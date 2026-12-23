'use client';

import { Card, ChipsInput, Skeleton, Switch } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import {
  AUTOFILL_TOOL_IDS,
  CRM_TOOL_IDS,
  forceTool,
  pickedChips,
  type ToolItem,
  toolState,
} from '../../../../lib/ai';
import { api } from '../../../../lib/client';
import type { FieldDef, TagDef } from '../../../../lib/crm';
import type { McpPick } from '../../../../lib/mcp';
import { rich, useT } from '../../../i18n';
import { ToolBones } from '../../../skeletons';
import { GlobalList } from './global-list';
import { ToolRow } from './tool-row';

// The agent's "Tools", "Fields the AI can read and save", "Tags the AI can use"
// and "Skills" (18-ai-tools criteria 1, 2, 13a, 23). Rules stay in the api; this only picks.

export interface ToolChoice {
  /** Forced on and off; a tool in neither follows the global default (AD-120). */
  tools: string[];
  toolsOff: string[];
  crm: { fields: string[]; tags: string[]; dealFields: string[] };
  skillIds: string[];
  /** 35-mcp-servers criterion 12. */
  mcpTools: McpPick[];
}

interface SkillOption {
  id: string;
  name: string;
  when: string;
  /** Hidden by the agency; only masters receive it. */
  hidden?: boolean;
}

interface SkillList {
  skills: SkillOption[];
  global: SkillOption[];
}

const FIELD_TOOLS = ['read_contact', 'save_field'];
const DEAL_TOOLS = ['create_deal', 'move_deal'];
const TAG_TOOLS = ['read_contact', 'add_tag', 'remove_tag'];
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
  const [autofill, setAutofill] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    Promise.all([
      api<ToolItem[]>(`/ai-tools?companyId=${companyId}`),
      api<FieldDef[]>(`/custom-fields?companyId=${companyId}`).catch(() => [] as FieldDef[]),
      api<TagDef[]>(`/tags?companyId=${companyId}`).catch(() => [] as TagDef[]),
      api<SkillList>(`/ai-skills?companyId=${companyId}`).catch(() => ({ skills: [], global: [] })),
      api<FieldDef[]>(`/deal-fields?companyId=${companyId}`).catch(() => [] as FieldDef[]),
      api<{ enabled: boolean }>(`/companies/${companyId}/ai-autofill`).catch(() => null),
    ])
      .then(([c, f, t, s, d, a]) => {
        setAutofill(a?.enabled ?? true);
        setDealFields(d);
        setCatalog(c);
        setFields(f);
        setTags(t);
        setSkills(s);
      })
      .catch(() => setFailed(true));
  }, [companyId]);

  if (failed) return <p className="muted">{tr('ai.couldntLoadTheTools')}</p>;
  if (!catalog) {
    return (
      <Card
        title={tr('ai.tools')}
        className="agent-card agent-tools"
        description={tr('ai.turnOnWhatTheAgentCan')}
      >
        <Skeleton>
          <ToolBones n={8} />
        </Skeleton>
      </Card>
    );
  }

  const groups: { id: 'crm' | 'default'; title: string }[] = [
    { id: 'crm', title: tr('ai.crmAndSales') },
    { id: 'default', title: tr('common.defaultTools') },
  ];
  const ticks = new Set(catalog.filter((t) => toolState(value, t).on).map((t) => t.id));
  const usesFields = FIELD_TOOLS.some((t) => ticks.has(t));
  const usesTags = TAG_TOOLS.some((t) => ticks.has(t));
  const globalSkills = skills.global.filter((s) => !s.hidden);
  // in the agent, but hidden by the agency since: listed only to be taken out
  const hiddenSkills = skills.global.filter((s) => s.hidden && value.skillIds.includes(s.id));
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

  const skillSwitch = (s: SkillOption) => (
    <Switch
      key={s.id}
      className="tool-row"
      label={<b>{s.name}</b>}
      description={s.when}
      checked={ticked.has(s.id)}
      disabled={!ticked.has(s.id) && ticked.size >= SKILLS_MAX}
      onChange={(next) => onChange({ ...value, skillIds: toggle(value.skillIds, s.id, next) })}
    />
  );

  return (
    <>
      <Card
        title={tr('ai.tools')}
        className="agent-card agent-tools"
        description={tr('ai.turnOnWhatTheAgentCan')}
      >
        {groups.map((g) => (
          <fieldset key={g.id} className="tool-group">
            <legend>{g.title}</legend>
            {g.id === 'crm' && !autofill && AUTOFILL_TOOL_IDS.some((t) => ticks.has(t)) && (
              <p className="tool-notice">
                {tr('ai.offByAutofill')} <a href="/bots/ai?settings">{tr('ai.openSettings')}</a>
              </p>
            )}
            <div className="tool-list">
              {catalog
                .filter((t) => t.group === g.id)
                .map((t) => (
                  <ToolRow
                    key={t.id}
                    tool={t}
                    state={toolState(value, t)}
                    isMaster={isMaster}
                    companyOff={!autofill && AUTOFILL_TOOL_IDS.includes(t.id)}
                    onForce={(on) => onChange({ ...value, ...forceTool(value, t.id, on) })}
                  />
                ))}
            </div>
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
            {value.crm.fields.length === 0 && (
              <p className="tool-origin warn">{tr('ai.noFieldPicked')}</p>
            )}
          </div>
        )}
        {usesTags && (
          <div className="tool-group">
            <span className="tool-group-title">{tr('ai.tagsTheAiCanUse')}</span>
            {tags.length === 0 ? (
              <p className="muted">{tr('ai.theCompanyHasNoTagsYet')}</p>
            ) : (
              <>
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
                {value.crm.tags.length === 0 && (
                  <p className="tool-origin warn">{tr('ai.noTagPicked')}</p>
                )}
              </>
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
        {skills.skills.length + globalSkills.length === 0 && (
          <p className="muted">
            {rich(
              tr,
              'ai.noSkillsYetCreateOneIn',
              {},
              { a: (c) => <a href="/bots/skills">{c}</a> },
            )}
          </p>
        )}
        {skills.skills.length > 0 && (
          <div className="tool-list">{skills.skills.map(skillSwitch)}</div>
        )}
        {globalSkills.length > 0 && (
          <GlobalList
            title={tr('ai.globalSkills')}
            items={globalSkills.map((s) => ({
              id: s.id,
              name: s.name,
              state: ticked.has(s.id) ? tr('ai.inUse') : tr('ai.available'),
              tone: ticked.has(s.id) ? 'on' : 'off',
            }))}
          >
            <div className="tool-list">{globalSkills.map(skillSwitch)}</div>
          </GlobalList>
        )}
        {hiddenSkills.length > 0 && (
          <fieldset className="tool-group">
            <legend>{tr('mcp.unavailable')}</legend>
            <div className="tool-list">{hiddenSkills.map(skillSwitch)}</div>
          </fieldset>
        )}
      </Card>
    </>
  );
}
