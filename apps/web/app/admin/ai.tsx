'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import type { McpServer } from '../../lib/mcp';
import {
  deleteQuestion,
  type SkillDetail,
  type SkillDraft,
  type SkillItem,
  sizeText,
} from '../../lib/skills';
import { McpServerPanel } from '../mcp-servers';
import { SkillForm } from '../skill-form';
import { ConfirmButton, ErrorLine } from '../ui';
import { Icon } from '../visual';

// Admin › IA (18-ai-tools criteria 25, 28-33, 36, 42): the instance's default tools, web search
// and global skills. The search key is write-only: the page sees only "termina em 1a2b".

type Provider = 'none' | 'tavily' | 'searxng';

interface AdminAi {
  disabledTools: string[];
  search: {
    provider: 'tavily' | 'searxng' | null;
    url: string | null;
    keyHint: string | null;
    dailyPerCompany: number;
    monthlyInstance: number;
  };
  skills: SkillItem[];
}

type SearchTest =
  | { ok: true; results: { title: string; url: string }[] }
  | { ok: false; code: string; text: string };

const DEFAULT_TOOLS = [
  ['data_hora', 'Data e hora'],
  ['calculadora', 'Calculadora'],
  ['ler_pagina', 'Ler página'],
  ['buscar_na_web', 'Busca na web'],
  ['buscar_na_base', 'Buscar na base'],
] as const;

const ERRORS: Record<string, string> = {
  invalid_settings: 'Confira os campos: Tavily precisa de uma chave e os limites são números.',
  invalid_url:
    'Endereço do SearXNG inválido: use https (http só para um host listado em AI_PRIVATE_HOSTS).',
  test_rate_limited: 'Muitos testes seguidos. Espere um minuto.',
};

const errorOf = (err: unknown) =>
  (err instanceof ApiError && err.code && ERRORS[err.code]) || 'Não foi possível salvar.';

export function AdminAiTab() {
  const [data, setData] = useState<AdminAi | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await api<AdminAi>('/admin/ai'));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (failed) return <p className="empty">Não foi possível carregar as configurações de IA.</p>;
  if (!data) return <p className="empty">Carregando…</p>;
  return (
    <div className="admin-ai">
      <DefaultTools data={data} onSaved={setData} />
      <WebSearch data={data} onSaved={setData} />
      <GlobalSkills skills={data.skills} reload={load} />
      <GlobalMcp />
    </div>
  );
}

function DefaultTools({ data, onSaved }: { data: AdminAi; onSaved: (d: AdminAi) => void }) {
  const [off, setOff] = useState<string[]>(data.disabledTools);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  async function save() {
    setError(null);
    setSaved(false);
    try {
      onSaved(await api<AdminAi>('/admin/ai', { method: 'PATCH', body: { disabledTools: off } }));
      setSaved(true);
    } catch (err) {
      setError(errorOf(err));
    }
  }
  return (
    <section className="bot-box" aria-label="Ferramentas padrão">
      <h2>Ferramentas padrão</h2>
      <p className="muted">
        Disponíveis para os agentes de IA de todas as agências. Desligada aqui, a ferramenta some
        dos agentes a partir do próximo turno, mas continua marcada neles.
      </p>
      {DEFAULT_TOOLS.map(([id, label]) => (
        <label key={id} className="tool-row">
          <input
            type="checkbox"
            role="switch"
            aria-checked={!off.includes(id)}
            checked={!off.includes(id)}
            onChange={(e) =>
              setOff((o) => (e.target.checked ? o.filter((x) => x !== id) : [...o, id]))
            }
          />
          <span>{label}</span>
        </label>
      ))}
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="button" className="primary" onClick={() => void save()}>
          Salvar
        </button>
        {saved && (
          <span className="muted" role="status">
            Salvo.
          </span>
        )}
      </div>
    </section>
  );
}

function WebSearch({ data, onSaved }: { data: AdminAi; onSaved: (d: AdminAi) => void }) {
  const s = data.search;
  const [provider, setProvider] = useState<Provider>(s.provider ?? 'none');
  const [key, setKey] = useState('');
  const [url, setUrl] = useState(s.url ?? '');
  const [daily, setDaily] = useState(String(s.dailyPerCompany));
  const [monthly, setMonthly] = useState(String(s.monthlyInstance));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [query, setQuery] = useState('');
  const [test, setTest] = useState<SearchTest | null>(null);
  const [testing, setTesting] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    const d = Number(daily);
    const m = Number(monthly);
    if (!Number.isInteger(d) || !Number.isInteger(m) || d < 0 || m < 0) {
      setError(ERRORS.invalid_settings as string);
      return;
    }
    const search: Record<string, unknown> = { provider, dailyPerCompany: d, monthlyInstance: m };
    if (provider === 'tavily' && key.trim()) search.key = key.trim();
    if (provider === 'searxng') search.url = url;
    try {
      const next = await api<AdminAi>('/admin/ai', { method: 'PATCH', body: { search } });
      onSaved(next);
      setKey('');
      setUrl(next.search.url ?? '');
      setSaved(true);
    } catch (err) {
      setError(errorOf(err));
    }
  }

  async function runTest(e: React.FormEvent) {
    e.preventDefault();
    if (testing || !query.trim()) return;
    setTesting(true);
    setTest(null);
    try {
      setTest(await api<SearchTest>('/admin/ai/search-test', { method: 'POST', body: { query } }));
    } catch (err) {
      setTest({ ok: false, code: 'error', text: errorOf(err) });
    } finally {
      setTesting(false);
    }
  }

  return (
    <section className="bot-box" aria-label="Busca na web">
      <h2>Busca na web</h2>
      <p className="muted">
        Sem provedor, a ferramenta "Busca na web" fica indisponível para todos. O Tavily tem plano
        grátis de 1.000 buscas por mês; o SearXNG é instalado por você e não custa nada.
      </p>
      <form className="bot-grid" onSubmit={save} aria-label="Provedor de busca">
        <label>
          Provedor
          <select value={provider} onChange={(e) => setProvider(e.target.value as Provider)}>
            <option value="none">Nenhum</option>
            <option value="tavily">Tavily (plano grátis)</option>
            <option value="searxng">SearXNG (próprio)</option>
          </select>
        </label>
        {provider === 'tavily' && (
          <label>
            Chave da API
            <input
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={
                s.provider === 'tavily' && s.keyHint ? `termina em ${s.keyHint}` : 'tvly-...'
              }
            />
            {s.provider === 'tavily' && s.keyHint && (
              <span className="muted">Deixe em branco para manter a chave salva.</span>
            )}
          </label>
        )}
        {provider === 'searxng' && (
          <label>
            Endereço do SearXNG
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://busca.exemplo.com"
              inputMode="url"
            />
          </label>
        )}
        <label>
          Buscas por dia por empresa
          <input
            value={daily}
            onChange={(e) => setDaily(e.target.value)}
            inputMode="numeric"
            size={6}
          />
        </label>
        <label>
          Buscas por mês na instalação
          <input
            value={monthly}
            onChange={(e) => setMonthly(e.target.value)}
            inputMode="numeric"
            size={8}
          />
        </label>
        <ErrorLine error={error} />
        <div className="row-actions">
          <button type="submit" className="primary">
            Salvar
          </button>
          {saved && (
            <span className="muted" role="status">
              Salvo.
            </span>
          )}
        </div>
      </form>
      <form className="inline" onSubmit={runTest} aria-label="Testar busca">
        <label>
          Testar busca
          <input
            value={query}
            maxLength={300}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ex.: previsão do tempo em São Paulo"
          />
        </label>
        <button type="submit" disabled={!data.search.provider}>
          {testing ? 'Buscando…' : 'Testar busca'}
        </button>
      </form>
      {test &&
        (test.ok ? (
          <ol className="search-results" aria-label="Resultados">
            {test.results.length === 0 && <li>Nenhum resultado.</li>}
            {test.results.map((r) => (
              <li key={r.url}>
                <b>{r.title || r.url}</b>
                <span className="muted"> · {r.url}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="error" role="alert">
            {test.text}
          </p>
        ))}
    </section>
  );
}

const EMPTY: SkillDraft = { name: '', when: '', content: '' };

function GlobalSkills({ skills, reload }: { skills: SkillItem[]; reload: () => Promise<void> }) {
  const [editing, setEditing] = useState<{ id: string | null; draft: SkillDraft } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function open(id: string) {
    setError(null);
    try {
      const d = await api<SkillDetail>(`/admin/ai/skills/${id}`);
      setEditing({ id, draft: { name: d.name, when: d.when, content: d.content } });
    } catch {
      setError('Não foi possível abrir a skill.');
    }
  }

  async function save(d: SkillDraft) {
    if (editing?.id) await api(`/admin/ai/skills/${editing.id}`, { method: 'PATCH', body: d });
    else await api('/admin/ai/skills', { method: 'POST', body: d });
    setEditing(null);
    await reload();
  }

  async function remove(id: string) {
    setError(null);
    try {
      await api(`/admin/ai/skills/${id}`, { method: 'DELETE' });
      await reload();
    } catch {
      setError('Não foi possível excluir a skill.');
    }
  }

  return (
    <section className="bot-box" aria-label="Skills globais">
      <h2>Skills globais</h2>
      <p className="muted">
        Toda empresa vê estas skills na página dos seus agentes de IA e escolhe se usa.
      </p>
      {editing ? (
        <SkillForm
          key={editing.id ?? 'new'}
          title={editing.id ? 'Editar skill global' : 'Nova skill global'}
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
      {skills.length === 0 ? (
        <p className="muted">Nenhuma skill global ainda.</p>
      ) : (
        <table aria-label="Skills globais">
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
            {skills.map((s) => (
              <tr key={s.id}>
                <td data-label="Skill">{s.name}</td>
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
    </section>
  );
}

/** "Servidores MCP globais" (35-mcp-servers criteria 23, 24, 24a): offered to every agency. */
function GlobalMcp() {
  const [items, setItems] = useState<McpServer[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      setItems((await api<{ items: McpServer[] }>('/admin/ai/mcp')).items);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <section className="bot-box mcp-page" aria-label="Servidores MCP globais">
      <h2>Servidores MCP globais</h2>
      <p className="muted">
        Toda agência vê estes servidores e suas ferramentas, sem o endereço nem os cabeçalhos, e
        pode escondê-los. No "Testar" dos agentes as ferramentas globais só são simuladas.
      </p>
      {failed ? (
        <p className="muted">Não foi possível carregar os servidores MCP globais.</p>
      ) : items === null ? (
        <p className="muted">Carregando…</p>
      ) : (
        <McpServerPanel items={items} base="/admin/ai/mcp" global onChanged={load} />
      )}
    </section>
  );
}
