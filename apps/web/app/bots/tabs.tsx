import { SectionNav } from '@superbaileys/ui';
import type { ReactNode } from 'react';
import type { Me } from '../../lib/types';

/**
 * The sections of "Bots" (13-ai-agents criterion 30): flows, AI agents, skills (18-ai-tools), knowledge base (36), MCPs (35), reports (33), transcription (27) and, for masters, connections.
 * Shown by `SectionNav` beside the page content (40-base-components criterion 11).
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
    | 'reports'
    | 'transcription'
    | 'connections';
}) {
  const tabs = [
    { id: 'flows', label: 'Fluxos', href: '/bots' },
    { id: 'ai', label: 'Agentes de IA', href: '/bots/ai' },
    { id: 'skills', label: 'Skills', href: '/bots/skills' },
    // 36-knowledge-base criterion 1: company admins and masters, like Skills' page
    ...(me.canManageTeam
      ? [{ id: 'knowledge', label: 'Base de conhecimento', href: '/bots/knowledge' }]
      : []),
    // 35-mcp-servers criterion 1: company admins and masters, like Skills' page
    ...(me.canManageTeam ? [{ id: 'mcp', label: 'MCPs', href: '/bots/mcp' }] : []),
    // 33-bot-fixes-reports criterion 18: the same people as "Fluxos"
    { id: 'reports', label: 'Relatórios', href: '/bots/reports' },
    // 27-audio-transcription criterion 1: company admins and masters, like AI agents
    ...(me.canManageTeam
      ? [{ id: 'transcription', label: 'Transcrição', href: '/bots/transcription' }]
      : []),
    ...(me.isMaster
      ? [{ id: 'connections', label: 'Conexões de IA', href: '/bots/connections' }]
      : []),
  ];
  return (
    <SectionNav label="Bots" items={tabs} current={current}>
      {children}
    </SectionNav>
  );
}
