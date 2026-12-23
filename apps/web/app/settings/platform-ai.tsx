'use client';

import { Switch } from '@superbaileys/ui';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { CRM_TOOL_IDS } from '../../lib/ai';
import { ApiError, api } from '../../lib/client';
import type { Translate } from '../../lib/i18n';
import type { McpServer } from '../../lib/mcp';
import { severalAgencies } from '../../lib/mode';
import { searchFailure, toolAbout, toolName } from '../../lib/server-text';
import {
  deleteQuestion,
  type SkillDetail,
  type SkillDraft,
  type SkillItem,
  sizeText,
} from '../../lib/skills';
import { useT } from '../i18n';
import { McpServerPanel } from '../mcp-servers';
import { SkillForm } from '../skill-form';
import { ErrorLine, MoreMenu } from '../ui';
import { Icon } from '../visual';
import { Rows, useSettings } from './parts';

// Platform › AI (18-ai-tools criteria 25, 28-33, 36, 42): the instance's default tools, web search
// and global skills. The search key is write-only: the page sees only "ends in 1a2b".

type Provider = 'none' | 'tavily' | 'searxng';

interface AdminAi {
  /** Default tools off by default, and CRM tools on by default (AD-120). */
  disabledTools: string[];
  crmTools: string[];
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

const DEFAULT_TOOL_IDS = ['date_time', 'calculator', 'read_page', 'search_web', 'search_knowledge'];

const errorTexts = (tr: Translate): Record<string, string> => ({
  invalid_settings: tr('admin.checkTheFieldsTavilyNeedsA'),
  invalid_url: tr('admin.invalidSearxngAddressUseHttpsHttp'),
  test_rate_limited: tr('admin.tooManyTestsInARow'),
});

const errorOf = (tr: Translate, err: unknown) =>
  (err instanceof ApiError && err.code && errorTexts(tr)[err.code]) || tr('common.couldntSave');

const PARTS = ['tools', 'search', 'skills', 'mcp'] as const;
type Part = (typeof PARTS)[number];

/** Platform › AI: what the installation offers to every agency, one part at a time. */
export function PlatformAi() {
  const tr = useT();
  const { me } = useSettings();
  const [data, setData] = useState<AdminAi | null>(null);
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [part, setPart] = useState<Part | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const last = useRef<Part | null>(null);
  // the button that was pressed is gone: the focus goes to the way back, and back to the row
  useEffect(() => {
    if (part) back.current?.focus();
    else if (last.current)
      list.current
        ?.querySelectorAll<HTMLButtonElement>('.row-open')
        [PARTS.indexOf(last.current)]?.focus();
    last.current = part;
  }, [part]);
  const load = useCallback(async () => {
    try {
      const [ai, mcp] = await Promise.all([
        api<AdminAi>('/admin/ai'),
        // the list below says when it could not be read, and the rest still opens
        api<{ items: McpServer[] }>('/admin/ai/mcp').catch(() => null),
      ]);
      setData(ai);
      setServers(mcp?.items ?? null);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (part && data)
    return (
      <div className="admin-ai">
        <button
          type="button"
          className="quiet settings-back"
          ref={back}
          aria-label={tr('settings.backToAi')}
          onClick={() => {
            setPart(null);
            void load();
          }}
        >
          <Icon name="back" />
          {tr('settings.ai')}
        </button>
        {part === 'tools' && <DefaultTools data={data} onSaved={setData} />}
        {part === 'search' && <WebSearch data={data} onSaved={setData} />}
        {part === 'skills' && <GlobalSkills skills={data.skills} reload={load} />}
        {part === 'mcp' && <GlobalMcp items={servers} reload={load} />}
      </div>
    );

  const row = (id: Part, name: string, sub: string, state: ReactNode) => ({
    id,
    name,
    sub,
    state,
    open: { label: tr('settings.openName', { name }), onOpen: () => setPart(id) },
  });
  const search = data?.search.provider;
  const forAll = severalAgencies(me) ? tr('settings.forEveryAgency') : tr('mode.forEverybody');
  return (
    <div ref={list}>
      <Rows
        label={tr('settings.ai')}
        head={[tr('settings.tool'), tr('common.status')]}
        empty=""
        failed={failed && tr('admin.couldntLoadTheAiSettings')}
        onRetry={() => void load()}
        items={
          data && [
            row(
              'tools',
              tr('ai.tools'),
              forAll,
              tr('settings.nOfMaxOn', {
                n:
                  data.crmTools.length +
                  DEFAULT_TOOL_IDS.filter((id) => !data.disabledTools.includes(id)).length,
                max: CRM_TOOL_IDS.length + DEFAULT_TOOL_IDS.length,
              }),
            ),
            row(
              'search',
              tr('admin.webSearch'),
              search === 'tavily' ? 'Tavily' : search === 'searxng' ? 'SearXNG' : forAll,
              <span className={search ? 'badge' : 'badge neutral'}>
                {search ? tr('settings.on') : tr('settings.off')}
              </span>,
            ),
            row(
              'skills',
              tr('admin.globalSkills'),
              forAll,
              tr('settings.nSkills', { n: data.skills.length }),
            ),
            row(
              'mcp',
              tr('admin.globalMcpServers'),
              forAll,
              servers && tr('settings.nServers', { n: servers.length }),
            ),
          ]
        }
      />
    </div>
  );
}

function DefaultTools({ data, onSaved }: { data: AdminAi; onSaved: (d: AdminAi) => void }) {
  const tr = useT();
  const [on, setOn] = useState<string[]>([
    ...data.crmTools,
    ...DEFAULT_TOOL_IDS.filter((id) => !data.disabledTools.includes(id)),
  ]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  async function save() {
    setError(null);
    setSaved(false);
    try {
      const body = {
        disabledTools: DEFAULT_TOOL_IDS.filter((id) => !on.includes(id)),
        crmTools: CRM_TOOL_IDS.filter((id) => on.includes(id)),
      };
      onSaved(await api<AdminAi>('/admin/ai', { method: 'PATCH', body }));
      setSaved(true);
    } catch (err) {
      setError(errorOf(tr, err));
    }
  }
  return (
    <section className="bot-box" aria-label={tr('ai.tools')}>
      <h2>{tr('ai.tools')}</h2>
      <p className="muted">{tr('admin.everyAgentFollowsThis')}</p>
      {[
        { title: tr('ai.crmAndSales'), ids: CRM_TOOL_IDS },
        { title: tr('common.defaultTools'), ids: DEFAULT_TOOL_IDS },
      ].map((g) => (
        <fieldset key={g.title} className="tool-group">
          <legend>{g.title}</legend>
          <div className="tool-list">
            {g.ids.map((id) => (
              <Switch
                key={id}
                className="tool-row"
                label={<b>{toolName(tr, { id })}</b>}
                description={toolAbout(tr, { id, about: '' })}
                checked={on.includes(id)}
                onChange={(next) => setOn((o) => (next ? [...o, id] : o.filter((x) => x !== id)))}
              />
            ))}
          </div>
        </fieldset>
      ))}
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="button" className="primary" onClick={() => void save()}>
          {tr('common.save')}
        </button>
        {saved && (
          <span className="muted" role="status">
            {tr('common.saved')}
          </span>
        )}
      </div>
    </section>
  );
}

function WebSearch({ data, onSaved }: { data: AdminAi; onSaved: (d: AdminAi) => void }) {
  const tr = useT();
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
      setError(errorTexts(tr).invalid_settings as string);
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
      setError(errorOf(tr, err));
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
      setTest({ ok: false, code: 'error', text: errorOf(tr, err) });
    } finally {
      setTesting(false);
    }
  }

  return (
    <section className="bot-box" aria-label={tr('admin.webSearch')}>
      <h2>{tr('admin.webSearch')}</h2>
      <p className="muted">{tr('admin.withoutAProviderTheWebSearch')}</p>
      <form className="bot-grid" onSubmit={save} aria-label={tr('admin.searchProvider')}>
        <label>
          {tr('admin.provider')}
          <select value={provider} onChange={(e) => setProvider(e.target.value as Provider)}>
            <option value="none">{tr('admin.none')}</option>
            <option value="tavily">Tavily</option>
            <option value="searxng">SearXNG</option>
          </select>
        </label>
        {provider === 'tavily' && (
          <label>
            {tr('admin.apiKey')}
            <input
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={
                s.provider === 'tavily' && s.keyHint
                  ? tr('admin.endsInKeyhint', { keyHint: s.keyHint })
                  : 'tvly-...'
              }
            />
            {s.provider === 'tavily' && s.keyHint && (
              <span className="muted">{tr('admin.leaveBlankToKeepTheSaved')}</span>
            )}
          </label>
        )}
        {provider === 'searxng' && (
          <label>
            {tr('admin.searxngAddress')}
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={tr('admin.httpsSearchExampleCom')}
              inputMode="url"
            />
          </label>
        )}
        <label>
          {tr('admin.searchesADayPerCompany')}
          <input
            value={daily}
            onChange={(e) => setDaily(e.target.value)}
            inputMode="numeric"
            size={6}
          />
        </label>
        <label>
          {tr('admin.searchesAMonthInTheInstallation')}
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
            {tr('common.save')}
          </button>
          {saved && (
            <span className="muted" role="status">
              {tr('common.saved')}
            </span>
          )}
        </div>
      </form>
      <form className="inline" onSubmit={runTest} aria-label={tr('admin.testSearch')}>
        <label>
          {tr('admin.testSearch')}
          <input
            value={query}
            maxLength={300}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr('admin.eGWeatherForecastInLondon')}
          />
        </label>
        <button type="submit" disabled={!data.search.provider}>
          {testing ? tr('admin.searching') : tr('admin.testSearch')}
        </button>
      </form>
      {test &&
        (test.ok ? (
          <ol className="search-results" aria-label={tr('admin.results')}>
            {test.results.length === 0 && <li>{tr('admin.noResults')}</li>}
            {test.results.map((r) => (
              <li key={r.url}>
                <b>{r.title || r.url}</b>
                <span className="muted"> · {r.url}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="error" role="alert">
            {searchFailure(tr, test)}
          </p>
        ))}
    </section>
  );
}

const EMPTY: SkillDraft = { name: '', when: '', content: '' };

function GlobalSkills({ skills, reload }: { skills: SkillItem[]; reload: () => Promise<void> }) {
  const tr = useT();
  const [editing, setEditing] = useState<{ id: string | null; draft: SkillDraft } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function open(id: string) {
    setError(null);
    try {
      const d = await api<SkillDetail>(`/admin/ai/skills/${id}`);
      setEditing({ id, draft: { name: d.name, when: d.when, content: d.content } });
    } catch {
      setError(tr('admin.couldntOpenTheSkill'));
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
      setError(tr('admin.couldntDeleteTheSkill'));
    }
  }

  return (
    <section className="bot-box" aria-label={tr('admin.globalSkills')}>
      <h2>{tr('admin.globalSkills')}</h2>
      {editing && (
        <SkillForm
          key={editing.id ?? 'new'}
          title={editing.id ? tr('admin.editGlobalSkill') : tr('admin.newGlobalSkill')}
          initial={editing.draft}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
      <div className="row-actions">
        <button
          type="button"
          className="primary"
          onClick={() => setEditing({ id: null, draft: EMPTY })}
        >
          <Icon name="plus" /> {tr('admin.newSkill')}
        </button>
      </div>
      <ErrorLine error={error} />
      {skills.length === 0 ? (
        <p className="muted">{tr('admin.noGlobalSkillsYet')}</p>
      ) : (
        <table aria-label={tr('admin.globalSkills')}>
          <thead>
            <tr>
              <th>{tr('admin.skill')}</th>
              <th>{tr('common.whenToUse')}</th>
              <th>{tr('common.size')}</th>
              <th>{tr('admin.agents')}</th>
              <th aria-label={tr('common.actions')} />
            </tr>
          </thead>
          <tbody>
            {skills.map((s) => (
              <tr key={s.id}>
                <td data-label={tr('admin.skill')}>{s.name}</td>
                <td data-label={tr('common.whenToUse')}>{s.when}</td>
                <td data-label={tr('common.size')}>{sizeText(tr, s.size)}</td>
                <td data-label={tr('admin.agents')}>{s.agents}</td>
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
    </section>
  );
}

/** The global MCP servers (35-mcp-servers criteria 23, 24, 24a): offered to every agency. */
function GlobalMcp({
  items,
  reload,
}: {
  /** Null when they could not be read. */
  items: McpServer[] | null;
  reload: () => Promise<void>;
}) {
  const tr = useT();
  const [adding, setAdding] = useState(false);
  return (
    <section className="bot-box mcp-page" aria-label={tr('admin.globalMcpServers')}>
      <h2>{tr('admin.globalMcpServers')}</h2>
      {items === null ? (
        <p className="muted">{tr('admin.couldntLoadTheGlobalMcpServers')}</p>
      ) : (
        <>
          <div className="row-actions">
            <button type="button" className="primary" onClick={() => setAdding(true)}>
              <Icon name="plus" /> {tr('mcp.newServer')}
            </button>
          </div>
          <McpServerPanel
            items={items}
            base="/admin/ai/mcp"
            global
            onChanged={reload}
            adding={adding}
            onAdding={setAdding}
          />
        </>
      )}
    </section>
  );
}
