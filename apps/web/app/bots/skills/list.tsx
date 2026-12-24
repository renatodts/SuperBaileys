'use client';

import { Bone, boneWidth, SkeletonTable, Switch, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../../lib/client';
import { setHiddenItem } from '../../../lib/mcp';
import {
  deleteQuestion,
  type SkillDetail,
  type SkillDraft,
  type SkillLists,
} from '../../../lib/skills';
import type { Me } from '../../../lib/types';
import { useT } from '../../i18n';
import { SkillForm } from '../../skill-form';
import { EmptyState, ErrorLine, MoreMenu } from '../../ui';
import { Icon } from '../../visual';
import { BotArea, useBotWorkspace } from '../area';

const EMPTY: SkillDraft = { name: '', when: '', content: '' };

type Editing = { id: string | null; draft: SkillDraft } | null;

/** "Bots › Skills" (18-ai-tools criteria 20-22): the workspace's skills and the global ones. */
export function SkillList({ me }: { me: Me }) {
  const tr = useT();
  const workspace = useBotWorkspace(me);
  const workspaceId = workspace.id;
  const [lists, setLists] = useState<SkillLists | null>(null);
  const [failed, setFailed] = useState(false);
  const setError = useToast('error');
  const say = useToast('success');
  const [editing, setEditing] = useState<Editing>(null);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      setLists(await api<SkillLists>(`/ai-skills?workspaceId=${workspaceId}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function open(id: string) {
    setError(null);
    try {
      const d = await api<SkillDetail>(`/ai-skills/${id}`);
      setEditing({ id, draft: { name: d.name, when: d.when, content: d.content } });
    } catch {
      setError(tr('skills.couldntOpenTheSkill'));
    }
  }

  async function save(d: SkillDraft) {
    if (editing?.id) {
      await api(`/ai-skills/${editing.id}`, { method: 'PATCH', body: d });
    } else {
      await api('/ai-skills', { method: 'POST', body: { workspaceId, ...d } });
    }
    setEditing(null);
    await load();
  }

  // 35-mcp-servers criterion 25: an admin hides a global skill in the workspace
  // 48-screen-layout criterion 3: one save at a time; the switch shows the server's value
  const [hiding, setHiding] = useState<string | null>(null);
  async function hide(id: string, on: boolean) {
    if (hiding) return;
    setError(null);
    say(null);
    setHiding(id);
    try {
      await setHiddenItem(api, workspaceId, 'skills', id, on);
      say(tr('common.saved'));
      await load();
    } catch {
      setError(tr('skills.theGlobalSkillCouldntBeChanged'));
    } finally {
      setHiding(null);
    }
  }

  async function remove(id: string) {
    setError(null);
    try {
      await api(`/ai-skills/${id}`, { method: 'DELETE' });
      await load();
    } catch {
      setError(tr('skills.couldntDeleteTheSkill'));
    }
  }

  return (
    <BotArea
      me={me}
      page="skills"
      workspace={workspace}
      className="skills-page"
      action={
        <button
          type="button"
          className="primary"
          onClick={() => setEditing({ id: null, draft: EMPTY })}
        >
          <Icon name="plus" /> {tr('skills.newSkill')}
        </button>
      }
    >
      {editing && (
        <SkillForm
          key={editing.id ?? 'new'}
          title={editing.id ? tr('skills.editSkill') : tr('skills.newSkill')}
          initial={editing.draft}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
      {failed ? (
        <p className="empty">{tr('skills.couldntLoadTheSkills')}</p>
      ) : lists === null ? (
        <SkeletonTable
          cols={[
            { label: tr('skills.skill') },
            { label: tr('common.whenToUse'), cell: (i) => <Bone w={boneWidth(i)} /> },
            { label: tr('skills.agents'), cell: () => <Bone w={16} /> },
            {
              label: tr('common.actions'),
              title: '',
              cell: () => (
                <div className="row-actions">
                  <Bone kind="button" w={70} />
                  <Bone kind="button" w={40} />
                </div>
              ),
            },
          ]}
        />
      ) : (
        <>
          {lists.skills.length === 0 ? (
            <EmptyState
              icon="note"
              title={tr('skills.noSkillsYet')}
              text={tr('skills.whatASkillIs')}
            />
          ) : (
            <table aria-label={tr('skills.workspaceSkills')}>
              <thead>
                <tr>
                  <th>{tr('skills.skill')}</th>
                  <th>{tr('common.whenToUse')}</th>
                  <th>{tr('skills.agents')}</th>
                  <th aria-label={tr('common.actions')} />
                </tr>
              </thead>
              <tbody>
                {lists.skills.map((s) => (
                  <tr key={s.id}>
                    <td data-label={tr('skills.skill')}>
                      <button type="button" className="link" onClick={() => void open(s.id)}>
                        {s.name}
                      </button>
                    </td>
                    <td data-label={tr('common.whenToUse')}>{s.when}</td>
                    <td data-label={tr('skills.agents')}>{s.agents}</td>
                    <td data-label={tr('common.actions')} className="row-actions">
                      <button type="button" onClick={() => void open(s.id)}>
                        {tr('common.edit')}
                      </button>
                      <MoreMenu
                        name={s.name}
                        items={[
                          {
                            id: 'delete',
                            label: tr('common.delete'),
                            danger: true,
                            question: deleteQuestion(tr, s.name, s.agents),
                            onSelect: () => remove(s.id),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {lists.global.length > 0 && (
            <section className="bot-box offered" aria-label={tr('skills.globalSkills')}>
              <h2>{tr('skills.globalSkills')}</h2>
              <p className="muted">{tr('skills.fromThePlatform')}</p>
              <div className="tool-list">
                {lists.global.map((s) => (
                  <Switch
                    key={s.id}
                    className="tool-row"
                    label={<b>{s.name}</b>}
                    description={`${tr('common.whenToUse')}: ${s.when}`}
                    checked={!s.hidden}
                    busy={hiding === s.id}
                    onChange={(on) => void hide(s.id, !on)}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </BotArea>
  );
}
