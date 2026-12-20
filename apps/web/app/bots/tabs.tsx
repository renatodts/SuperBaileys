import type { Me } from '../../lib/types';

/** The tabs of "Bots" (13-ai-agents criterion 30): flows, AI agents, skills (18-ai-tools) and, for masters, connections. */
export function BotTabs({
  me,
  current,
}: {
  me: Me;
  current: 'flows' | 'ai' | 'skills' | 'connections';
}) {
  const tabs = [
    { id: 'flows', label: 'Fluxos', href: '/bots' },
    { id: 'ai', label: 'Agentes de IA', href: '/bots/ai' },
    { id: 'skills', label: 'Skills', href: '/bots/skills' },
    ...(me.isMaster
      ? [{ id: 'connections', label: 'Conexões de IA', href: '/bots/connections' }]
      : []),
  ];
  return (
    <nav className="tabs bot-tabs" aria-label="Bots">
      {tabs.map((t) => (
        <a key={t.id} href={t.href} aria-current={t.id === current ? 'page' : undefined}>
          {t.label}
        </a>
      ))}
    </nav>
  );
}
