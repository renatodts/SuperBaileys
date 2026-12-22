import { SectionNav } from '@superbaileys/ui';
import type { ReactNode } from 'react';
import { lacksCompany } from '../../lib/brand';
import type { Me } from '../../lib/types';
import { useT } from '../i18n';
import { NoCompany } from '../ui';

/**
 * The sections of "Bots" (13-ai-agents criterion 30): flows, AI agents, skills (18-ai-tools), knowledge base (36), MCPs (35), credentials (51), reports (33), transcription (27) and, for masters, connections.
 * Every section but the agency's connections belongs to a company, so without one it says so.
 * Shown by `SectionNav` beside the page content (41-base-components criterion 11).
 */
export function BotTabs({
  me,
  current,
  children,
}: {
  me: Me;
  children: ReactNode;
  current:
    | 'flows'
    | 'ai'
    | 'skills'
    | 'knowledge'
    | 'mcp'
    | 'credentials'
    | 'reports'
    | 'transcription'
    | 'connections';
}) {
  const tr = useT();
  const tabs = [
    { id: 'flows', label: tr('bots.flows'), href: '/bots' },
    { id: 'ai', label: tr('common.aiAgents'), href: '/bots/ai' },
    { id: 'skills', label: tr('bots.skills'), href: '/bots/skills' },
    // 36-knowledge-base criterion 1: company admins and masters, like Skills' page
    ...(me.canManageTeam
      ? [{ id: 'knowledge', label: tr('bots.knowledgeBase'), href: '/bots/knowledge' }]
      : []),
    // 35-mcp-servers criterion 1: company admins and masters, like Skills' page
    ...(me.canManageTeam ? [{ id: 'mcp', label: tr('bots.mcps'), href: '/bots/mcp' }] : []),
    // 51-http-integrations criterion 1: the same people as "MCPs"
    ...(me.canManageTeam
      ? [{ id: 'credentials', label: tr('common.credentials'), href: '/bots/credentials' }]
      : []),
    // 33-bot-fixes-reports criterion 18: the same people as "Fluxos"
    { id: 'reports', label: tr('bots.reports'), href: '/bots/reports' },
    // 27-audio-transcription criterion 1: company admins and masters, like AI agents
    ...(me.canManageTeam
      ? [{ id: 'transcription', label: tr('bots.transcription'), href: '/bots/transcription' }]
      : []),
    ...(me.isMaster
      ? [{ id: 'connections', label: tr('bots.aiConnections'), href: '/bots/connections' }]
      : []),
  ];
  return (
    <SectionNav label={tr('common.bots')} items={tabs} current={current}>
      {current !== 'connections' && lacksCompany(me) ? <NoCompany /> : children}
    </SectionNav>
  );
}
