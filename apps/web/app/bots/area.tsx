'use client';

import { SectionNav, skeletonsNavigated } from '@superbaileys/ui';
import { type ReactNode, useEffect, useInsertionEffect, useRef } from 'react';
import { type BotPage, botAreas, fromTabOf } from '../../lib/bot-areas';
import { lacksWorkspace } from '../../lib/brand';
import type { Me } from '../../lib/types';
import { TopBar } from '../chrome';
import { useT } from '../i18n';
import { NoWorkspace } from '../ui';
import { useWorkspaceChoice } from '../workspace-choice';

export interface BotWorkspace {
  /** The workspaces whose bots the person manages. */
  list: Me['workspaces'];
  /** '' until the page is in the browser. */
  id: string;
  pick: (id: string) => void;
}

/** The workspace of a page of Bots, remembered for every page with a picker. */
export function useBotWorkspace(me: Me, wanted?: string): BotWorkspace {
  const list = me.workspaces
    .filter((c) => c.role === 'admin')
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const [id, pick] = useWorkspaceChoice(me.user.id, list, wanted);
  return { list, id, pick };
}

/**
 * A page of Bots (95-ux-review criteria 9, 10): the categories beside it, then one head with the
 * category, the workspace and the main button, and the tabs of the category.
 */
export function BotArea({
  me,
  page,
  workspace,
  action,
  className,
  children,
}: {
  me: Me;
  page: BotPage;
  /** Absent on a page of no single workspace. */
  workspace?: BotWorkspace;
  /** The main button. */
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const tr = useT();
  const areas = botAreas(tr);
  const area = areas.find((a) => a.tabs.some((t) => t.id === page));
  const tabs = useRef<HTMLElement>(null);
  // these tabs are addresses, so each is a page that loads; its skeletons stay as a tab's do (AD-119)
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for the page that loaded
  useInsertionEffect(() => {
    if (area && fromTabOf(area, document.referrer, window.location)) skeletonsNavigated('tab');
  }, []);
  // on a phone the tabs scroll sideways: the open one comes into view, and the page stays
  useEffect(() => {
    const nav = tabs.current;
    const open = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !open) return;
    nav.scrollLeft = open.offsetLeft - (nav.clientWidth - open.offsetWidth) / 2;
  }, []);
  if (!area) return null;
  const empty = !!workspace && lacksWorkspace(me);
  const main = !empty && action ? <div className="bots-action">{action}</div> : null;
  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className={`page bots${className ? ` ${className}` : ''}`}>
        <SectionNav label={tr('common.bots')} items={areas} current={area.id}>
          <div className="bots-head">
            <h1>{area.label}</h1>
            {workspace && workspace.list.length > 1 && (
              <label>
                {tr('common.workspace')}
                <select value={workspace.id} onChange={(e) => workspace.pick(e.target.value)}>
                  {workspace.list.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {area.tabs.length === 1 && main}
          </div>
          {area.tabs.length > 1 && (
            <div className="bots-tabs">
              <nav className="tabs" aria-label={area.label} ref={tabs}>
                {area.tabs.map((t) => (
                  <a key={t.id} href={t.href} aria-current={t.id === page ? 'page' : undefined}>
                    {t.label}
                  </a>
                ))}
              </nav>
              {main}
            </div>
          )}
          {empty ? <NoWorkspace /> : children}
        </SectionNav>
      </main>
    </div>
  );
}
