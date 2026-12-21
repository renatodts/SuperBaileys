'use client';

import { Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../../lib/client';
import { setHiddenItem } from '../../../lib/mcp';
import {
  deleteQuestion,
  type SkillDetail,
  type SkillDraft,
  type SkillLists,
  sizeText,
} from '../../../lib/skills';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { useCompanyChoice } from '../../company-choice';
import { SkillForm } from '../../skill-form';
import { ConfirmButton, ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotTabs } from '../tabs';

const EMPTY: SkillDraft = { name: '', when: '', content: '' };

type Editing = { id: string | null; draft: SkillDraft } | null;

/** "Bots › Skills" (18-ai-tools criteria 20-22): the company's skills and the global ones. */
export function SkillList({ me }: { me: Me }) {
  const companies = me.companies
    .filter((c) => c.role === 'admin' || me.isMaster)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const [companyId, setCompanyId] = useCompanyChoice(me.user.id, companies);
  const [lists, setLists] = useState<SkillLists | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing>(null);

  const load = useCallback(async () => {
    if (!companyId) return;
    try {
      setLists(await api<SkillLists>(`/ai-skills?companyId=${companyId}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function open(id: string) {
    setError(null);
    try {
      const d = await api<SkillDetail>(`/ai-skills/${id}`);
      setEditing({ id, draft: { name: d.name, when: d.when, content: d.content } });
    } catch {
      setError('Não foi possível abrir a skill.');
    }
  }

  async function save(d: SkillDraft) {
    if (editing?.id) {
      await api(`/ai-skills/${editing.id}`, { method: 'PATCH', body: d });
    } else {
      await api('/ai-skills', { method: 'POST', body: { companyId, ...d } });
    }
    setEditing(null);
    await load();
  }

  // 35-mcp-servers criterion 25: a master hides a global skill for the whole agency
  // 48-screen-layout criterion 3: one save at a time; the switch shows the server's value
  const [hiding, setHiding] = useState<string | null>(null);
  async function hide(id: string, on: boolean) {
    if (hiding) return;
    setError(null);
    setHiding(id);
    try {
      await setHiddenItem(api, 'skills', id, on);
      await load();
    } catch {
      setError('Não foi possível mudar a skill global.');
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
      setError('Não foi possível excluir a skill.');
    }
  }

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots ai-page skills-page">
        <h1>Bots</h1>
        <BotTabs me={me} current="skills">
          <p className="muted">
            Skills são instruções longas que o agente de IA lê só quando precisa, por exemplo a
            política de trocas ou a tabela de frete. Ligue-as na página de cada agente.
          </p>
          {companies.length > 1 && (
            <label className="company-pick">
              Empresa
              <select
                value={companyId}
                onChange={(e) => {
                  setEditing(null);
                  setCompanyId(e.target.value);
                }}
              >
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {editing ? (
            <SkillForm
              key={editing.id ?? 'new'}
              title={editing.id ? 'Editar skill' : 'Nova skill'}
              initial={editing.draft}
              onSave={save}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <div className="row-actions">
              <button
                type="button"
                className="primary"
                onClick={() => setEditing({ id: null, draft: EMPTY })}
              >
                <Icon name="plus" />
                Nova skill
              </button>
            </div>
          )}
          <ErrorLine error={error} />
          {failed ? (
            <p className="empty">Não foi possível carregar as skills.</p>
          ) : lists === null ? (
            <p className="empty">Carregando…</p>
          ) : (
            <>
              {lists.skills.length === 0 ? (
                <p className="empty">
                  <strong>Nenhuma skill ainda.</strong>
                </p>
              ) : (
                <table aria-label="Skills da empresa">
                  <thead>
                    <tr>
                      <th>Skill</th>
                      <th>Quando usar</th>
                      <th>Tamanho</th>
                      <th>Agentes</th>
                      <th aria-label="Ações" />
                    </tr>
                  </thead>
                  <tbody>
                    {lists.skills.map((s) => (
                      <tr key={s.id}>
                        <td data-label="Skill">
                          <button type="button" className="link" onClick={() => void open(s.id)}>
                            {s.name}
                          </button>
                        </td>
                        <td data-label="Quando usar">{s.when}</td>
                        <td data-label="Tamanho">{sizeText(s.size)}</td>
                        <td data-label="Agentes">{s.agents}</td>
                        <td data-label="Ações" className="row-actions">
                          <button type="button" onClick={() => void open(s.id)}>
                            Editar
                          </button>
                          <ConfirmButton
                            label="Excluir"
                            question={deleteQuestion(s.name, s.agents)}
                            onConfirm={() => remove(s.id)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <h2>Skills globais</h2>
              {lists.global.length === 0 ? (
                <p className="muted">Nenhuma skill global na instalação.</p>
              ) : (
                <table aria-label="Skills globais">
                  <thead>
                    <tr>
                      <th>Skill</th>
                      <th>Quando usar</th>
                      <th>Tamanho</th>
                      {lists.canHide && <th>Agência</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {lists.global.map((s) => (
                      <tr key={s.id}>
                        <td data-label="Skill">
                          {s.name}
                          {s.hidden && <span className="muted"> · Escondida pela agência</span>}
                        </td>
                        <td data-label="Quando usar">{s.when}</td>
                        <td data-label="Tamanho">{sizeText(s.size)}</td>
                        {lists.canHide && (
                          <td data-label="Agência">
                            <Switch
                              label="Mostrar para a agência"
                              checked={!s.hidden}
                              busy={hiding === s.id}
                              onChange={(on) => void hide(s.id, !on)}
                            />
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </BotTabs>
      </main>
    </div>
  );
}
