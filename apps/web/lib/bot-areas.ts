import type { Translate } from './i18n';
import type { Me } from './types';

/** One page of Bots. */
export type BotPage =
  | 'flows'
  | 'agents'
  | 'skills'
  | 'knowledge'
  | 'tools'
  | 'connections'
  | 'mcp'
  | 'credentials'
  | 'transcription'
  | 'reports';

export interface BotArea {
  id: 'flows' | 'ai' | 'integrations' | 'reports';
  label: string;
  /** The first tab the person may open. */
  href: string;
  tabs: { id: BotPage; label: string; href: string }[];
}

/**
 * The categories of Bots with their tabs (95-ux-review criterion 9, AD-116). Company admins and
 * masters open them all, but the AI connections and the default tools belong to the agency: only
 * masters.
 */
export function botAreas(tr: Translate, me: Pick<Me, 'isMaster'>): BotArea[] {
  const area = (id: BotArea['id'], label: string, tabs: BotArea['tabs']): BotArea => ({
    id,
    label,
    href: tabs[0]?.href ?? '/bots',
    tabs,
  });
  return [
    area('flows', tr('bots.flows'), [{ id: 'flows', label: tr('bots.flows'), href: '/bots' }]),
    area('ai', tr('common.aiAgents'), [
      { id: 'agents', label: tr('bots.agents'), href: '/bots/ai' },
      { id: 'skills', label: tr('bots.skills'), href: '/bots/skills' },
      { id: 'knowledge', label: tr('bots.knowledgeBase'), href: '/bots/knowledge' },
      ...(me.isMaster
        ? [{ id: 'tools' as const, label: tr('common.defaultTools'), href: '/bots/tools' }]
        : []),
    ]),
    area('integrations', tr('bots.integrations'), [
      ...(me.isMaster
        ? [
            {
              id: 'connections' as const,
              label: tr('bots.aiConnections'),
              href: '/bots/connections',
            },
          ]
        : []),
      { id: 'mcp', label: tr('bots.externalTools'), href: '/bots/mcp' },
      { id: 'credentials', label: tr('common.credentials'), href: '/bots/credentials' },
      { id: 'transcription', label: tr('bots.transcription'), href: '/bots/transcription' },
    ]),
    area('reports', tr('bots.reports'), [
      { id: 'reports', label: tr('bots.reports'), href: '/bots/reports' },
    ]),
  ];
}

/** Whether the person came from another tab of the same category, and not from elsewhere. */
export function fromTabOf(
  area: Pick<BotArea, 'tabs'>,
  referrer: string,
  here: { origin: string; pathname: string },
): boolean {
  if (!URL.canParse(referrer)) return false;
  const from = new URL(referrer);
  return (
    from.origin === here.origin &&
    from.pathname !== here.pathname &&
    area.tabs.some((t) => t.href === from.pathname)
  );
}
