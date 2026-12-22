// Wording and small rules of the account screens (05-accounts). Pure, so the tests reach them.

import { dealActivityText } from './sales';

export type InviteRole = 'master' | 'admin' | 'agent';
export type LimitKind = 'companies' | 'numbers' | 'users';

export const ROLE_LABEL: Record<InviteRole, string> = {
  master: 'Master da agência',
  admin: 'Admin da empresa',
  agent: 'Atendente',
};

/** Roles a manager may invite (PO Q6: a company admin invites only agents). */
export const invitableRoles = (isMaster: boolean): InviteRole[] =>
  isMaster ? ['master', 'admin', 'agent'] : ['agent'];

/** "3 / 5", "2 / sem limite" (criterion 4). */
export const usageText = (used: number, max: number | undefined) =>
  `${used} / ${max === undefined ? 'sem limite' : max}`;

const LIMIT_NAME: Record<LimitKind, string> = {
  companies: 'empresas',
  numbers: 'números',
  users: 'usuários',
};

/** Criteria 13, 14: "Limite de empresas atingido (2). Fale com o administrador da plataforma." */
export const limitText = (kind: LimitKind, max: number) =>
  `Limite de ${LIMIT_NAME[kind]} atingido (${max}). Fale com o administrador da plataforma.`;

/** Prefills the agency identifier from its name (criterion 5). */
export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** Reads a limit input: blank is "no limit", else a whole number from 0. */
export function parseLimitInput(raw: string): number | null | 'invalid' {
  const v = raw.trim();
  if (!v) return null;
  if (!/^\d+$/.test(v)) return 'invalid';
  return Number(v);
}

export const inviteLink = (origin: string, token: string) => `${origin}/invite/${token}`;
export const resetLink = (origin: string, token: string) => `${origin}/reset/${token}`;

export const ONCE_NOTE = 'Este link vale por 7 dias e só aparece agora.';
export const RESET_NOTE = 'Este link vale por 24 horas e só aparece agora.';
export const INVITE_GONE =
  'Este convite expirou, já foi usado ou foi cancelado. Peça um novo a quem convidou você.';

/** Messages of the account routes' error codes. */
/** "28/12 às 14:30" in the reader's time zone. */
const dayText = (iso: unknown) => {
  const d = new Date(String(iso ?? ''));
  if (Number.isNaN(d.getTime())) return 'alguns dias';
  const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${time}`;
};

export function accountErrorText(code: string | undefined, body: Record<string, unknown> = {}) {
  switch (code) {
    case 'limit_reached':
      return limitText(body.limit as LimitKind, Number(body.max));
    case 'slug_taken':
      return 'Este identificador já está em uso';
    case 'already_member':
      return 'Essa pessoa já tem esse acesso.';
    case 'last_master':
      return 'A agência precisa de pelo menos um master.';
    // 29-accounts-security criteria 7, 14
    case 'last_admin':
      return 'Esta empresa precisa de pelo menos um admin. Peça ao master da agência para tornar outra pessoa admin primeiro.';
    case 'agency_blocked':
      return 'Este convite não pode ser aceito agora porque a agência está bloqueada. Fale com quem convidou você.';
    case 'company_archived':
      return 'Este convite não pode ser aceito agora porque a empresa foi arquivada. Fale com quem convidou você.';
    case 'not_in_agency':
      return 'Essa pessoa ainda não está na agência. Envie um convite.';
    case 'invalid_signature':
      return 'Use até 40 caracteres na assinatura, sem *, _, ~ ou crase.';
    case 'weak_password':
      return 'A senha precisa ter pelo menos 12 caracteres.';
    case 'invalid_credentials':
      return 'Senha atual incorreta.';
    case 'invalid_code':
      return 'Código de instalação incorreto. Veja o log da api.';
    case 'already_set_up':
      return 'Esta instalação já tem um super-admin.';
    case 'email_taken':
      return 'Já existe uma conta com este e-mail.';
    case 'too_many_attempts':
      return 'Muitas tentativas. Tente de novo em alguns minutos.';
    case 'forbidden':
      return 'Você não tem permissão para isso.';
    case 'not_found':
      return 'Não encontrado. Atualize a página.';
    case 'used':
    case 'expired':
    case 'revoked':
      return INVITE_GONE;
    case 'wrong_account':
      return `Este convite é para ${String(body.email ?? 'outro e-mail')}. Saia e entre com essa conta.`;
    case 'invalid_request':
      return 'Confira os campos e tente de novo.';
    // 06-white-label criteria 8, 14, 20
    case 'domain_taken':
      return 'Este domínio já é de outra agência. Peça ao administrador da instância para liberar.';
    // 52-agency-domains
    case 'domains_disabled':
      return 'O cadastro de domínios está desligado. Peça ao administrador da instância.';
    case 'domain_limit':
      return `Sua agência trocou de domínio muitas vezes. Tente de novo a partir de ${dayText(body.retryAt)}.`;
    case 'domain_in_use':
      return 'Você está usando este domínio agora.';
    case 'invalid_domain':
      return 'Domínio inválido.';
    case 'low_contrast':
      return 'Essa cor deixa o texto dos botões ilegível. Escolha uma cor mais escura.';
    case 'unsupported_image':
    case 'too_large':
      return 'Use PNG, JPEG ou WebP de até 512 KB.';
    case 'storage_unavailable':
      return 'Não foi possível guardar o arquivo agora. Tente de novo.';
    default:
      return 'Algo deu errado. Tente de novo.';
  }
}

export interface AuditItem {
  id: string;
  at: string;
  agency: { id: string; name: string } | null;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string | null;
  detail: Record<string, unknown>;
}

const roleWord = (r: unknown) => ROLE_LABEL[r as InviteRole] ?? String(r ?? '');

/** "Agência Alfa (Atendente); Beta (Master da agência)" (29-accounts-security criterion 16). */
export const rolesText = (agencies: { name: string; roles: string[] }[]) =>
  agencies.map((a) => `${a.name} (${a.roles.map(roleWord).join(', ')})`).join('; ');

const CREDENTIAL_PART: Record<string, string> = {
  name: 'nome',
  kind: 'tipo',
  host: 'endereço',
  headerName: 'cabeçalho',
  secret: 'segredo',
};

/** One Portuguese sentence per audit row (criterion 33). */
export function auditSentence(item: AuditItem): string {
  const d = item.detail;
  const who = item.actorName;
  const s = (k: string) => String(d[k] ?? '');
  const where = d.companyName ? ` em ${s('companyName')}` : '';
  const names = (k: string) => {
    const list = d[k];
    if (!Array.isArray(list)) return '';
    return list.length ? ` (pessoas: ${list.join(', ')})` : ' (sem pessoas)';
  };
  switch (item.action) {
    case 'setup.completed':
      return `${who} concluiu a primeira instalação`;
    case 'agency.created':
      return `${who} criou a agência ${s('name')}`;
    case 'agency.updated':
      return `${who} alterou o nome ou os limites da agência`;
    case 'agency.branding_updated':
      return `${who} alterou a marca da agência`;
    case 'agency.domain_set': {
      const to = d.to ? String(d.to) : null;
      return to ? `${who} definiu o domínio próprio ${to}` : `${who} removeu o domínio próprio`;
    }
    case 'agency.domain_requested':
      return `${who} cadastrou o domínio ${s('domain')}`;
    case 'agency.domain_verified':
      return `${who} verificou o domínio ${s('domain')}`;
    case 'agency.domain_cancelled':
      return `${who} cancelou o cadastro do domínio ${s('domain')}`;
    case 'agency.blocked':
      return `${who} bloqueou a agência ${s('name')}`;
    case 'agency.unblocked':
      return `${who} desbloqueou a agência ${s('name')}`;
    case 'company.created':
      return `${who} criou a empresa ${s('name')}`;
    case 'company.renamed':
      return `${who} renomeou a empresa ${s('from')} para ${s('to')}`;
    case 'company.archived':
      return `${who} arquivou a empresa ${s('name')}`;
    case 'company.unarchived':
      return `${who} desarquivou a empresa ${s('name')}`;
    case 'invitation.created':
      return `${who} convidou ${s('email')} como ${roleWord(d.role)}${where}`;
    case 'invitation.revoked':
      return `${who} cancelou o convite de ${s('email')}`;
    case 'invitation.accepted':
      return `${who} aceitou o convite como ${roleWord(d.role)}`;
    // 29-accounts-security criterion 19: an admin stepping down or leaving on their own
    case 'member.role_changed':
      if (d.self) return `${who} passou a ser ${roleWord(d.role)}${where}`;
      return `${who} definiu ${s('name')} como ${roleWord(d.role)}${where}`;
    case 'member.removed':
      if (d.self) return `${who} saiu de ${s('companyName')}`;
      return `${who} removeu ${s('name')}${d.companyName ? ` de ${s('companyName')}` : ''}`;
    case 'master.added':
      return `${who} tornou ${s('name')} master da agência`;
    case 'master.removed':
      return `${who} tirou ${s('name')} de master da agência`;
    case 'password_reset.created':
      return `${who} gerou um link de nova senha para ${s('name')}`;
    case 'password_reset.used':
      return `${who} definiu uma nova senha`;
    case 'user.login':
      return `${who} entrou no painel`;
    // 57-inbox-replies
    case 'quick_reply.created':
      return `${who} criou a resposta rápida /${s('shortcut')}`;
    case 'quick_reply.updated':
      return `${who} alterou a resposta rápida /${s('shortcut')}`;
    case 'quick_reply.deleted':
      return `${who} excluiu a resposta rápida /${s('shortcut')}`;
    // 58-inbox-queues criterion 2
    case 'queue.created':
      return `${who} criou a fila ${s('name')}${names('members')}`;
    case 'queue.updated':
      return d.from
        ? `${who} renomeou a fila ${s('from')} para ${s('name')}${names('members')}`
        : `${who} alterou a fila ${s('name')}${names('members')}`;
    case 'queue.deleted':
      return `${who} excluiu a fila ${s('name')}`;
    case 'number.queue':
      return d.queueName
        ? `${who} colocou o número ${s('label')} na fila ${s('queueName')}`
        : `${who} tirou o número ${s('label')} da fila`;
    case 'number.typing':
      return `${who} ${d.on ? 'ligou' : 'desligou'} o aviso de cliente digitando no número ${s('label')}`;
    case 'number.created':
      return `${who} adicionou o número ${s('label')}`;
    // 26-history-sync
    case 'number.history_sync':
      return `${who} pediu o histórico recente de ${s('queued')} conversas (últimos ${s('days')} dias)`;
    // 08-crm
    case 'contacts.import':
      return `${who} importou ${s('fileName') || 'um CSV'}: ${s('created')} novos, ${s('updated')} atualizados, ${s('skipped')} ignorados`;
    // 61-crm-tools
    case 'contacts.export': {
      const n = Number(d.count ?? 0);
      const part = [d.search && 'busca', d.tag && 'etiqueta'].filter(Boolean).join(' e ');
      return `${who} exportou ${n} ${n === 1 ? 'contato' : 'contatos'}${part ? ` (com filtro de ${part})` : ''}`;
    }
    case 'conversation.start':
      return `${who} iniciou uma conversa com ${s('contact') || 'um contato'} pelo número ${s('number')}`;
    case 'contact.create':
      return `${who} criou um contato`;
    case 'contact.update':
      return `${who} alterou um contato`;
    case 'contact.import':
      return d.created ? `${who} importou um contato` : `${who} atualizou um contato por CSV`;
    case 'contact.delete':
      return `${who} excluiu o contato ${s('name') || s('phone')}`;
    // 60-contact-merge
    case 'contact.merge': {
      const other = d.other as { name?: string; phone?: string } | undefined;
      return `${who} mesclou o contato ${other?.name || other?.phone || ''} em ${s('name') || s('phone')}`;
    }
    case 'contact.not_duplicate':
      return `${who} marcou dois contatos como pessoas diferentes`;
    case 'contact.tag_add':
      return `${who} adicionou a etiqueta ${s('tag')} a um contato`;
    case 'contact.tag_remove':
      return `${who} removeu a etiqueta ${s('tag')} de um contato`;
    case 'tag.create':
      return `${who} criou a etiqueta ${s('name')}`;
    case 'tag.update':
      return `${who} alterou uma etiqueta`;
    case 'tag.delete':
      return `${who} excluiu a etiqueta ${s('name')}`;
    // 64-tag-suggestions
    case 'tag.suggestion_apply': {
      const n = Number(d.contacts ?? 0);
      return `${who} aplicou a etiqueta sugerida ${s('name')} em ${n} ${n === 1 ? 'contato' : 'contatos'}`;
    }
    case 'tag.suggestion_dismiss':
      return `${who} descartou a etiqueta sugerida ${s('name')}`;
    case 'tag.merge':
      return `${who} juntou a etiqueta ${s('other')} em ${s('name')}`;
    case 'tag.keep_apart':
      return `${who} manteve separadas as etiquetas ${
        Array.isArray(d.names) ? d.names.map(String).join(' e ') : ''
      }`;
    case 'custom_field.create':
      return `${who} criou o campo ${s('label')}`;
    case 'custom_field.update':
      // 41-base-components criterion 12
      if ('after' in d) return `${who} mudou a ordem do campo ${s('key')}`;
      return `${who} alterou o campo ${s('key')}`;
    case 'custom_field.delete':
      return `${who} excluiu o campo ${s('label')}`;
    // 34-ai-extra-tools criteria 8, 9
    case 'contact.ai_autofill':
      return d.to
        ? `${who} desligou o preenchimento automático pela IA em um contato`
        : `${who} ligou o preenchimento automático pela IA em um contato`;
    case 'company.ai_autofill':
      return d.to
        ? `${who} ligou o preenchimento automático pela IA da empresa`
        : `${who} desligou o preenchimento automático pela IA da empresa`;
    case 'contact.bot':
      return d.to
        ? `${who} marcou "Não usar bot" em um contato`
        : `${who} desmarcou "Não usar bot" em um contato`;
    // 09-sales: the deal's history sentences, one set for both screens (19-agent-docs criterion 22)
    case 'deal.create':
    case 'deal.move':
    case 'deal.status':
    case 'deal.update':
    case 'deal.delete':
      return dealActivityText({
        id: item.id,
        action: item.action,
        actorName: who,
        detail: d,
        createdAt: item.at,
      });
    // 63-sales-pipelines
    case 'pipeline.create':
      return `${who} criou o funil ${s('name')}`;
    case 'pipeline.update':
      if (d.isDefault) return `${who} tornou o funil ${s('name')} o padrão`;
      if ('after' in d) return `${who} mudou a ordem do funil ${s('name')}`;
      return `${who} renomeou o funil ${s('from')} para ${s('to')}`;
    case 'pipeline.delete':
      return `${who} excluiu o funil ${s('name')}`;
    case 'deal_field.create':
      return `${who} criou o campo de negócio ${s('label')}`;
    case 'deal_field.update':
      if ('after' in d) return `${who} mudou a ordem do campo de negócio ${s('key')}`;
      return `${who} alterou o campo de negócio ${s('key')}`;
    case 'deal_field.delete':
      return `${who} excluiu o campo de negócio ${s('label')}`;
    case 'stage.create':
      return `${who} criou a etapa ${s('name')} no funil`;
    case 'stage.update':
      if (d.move || 'after' in d) return `${who} moveu a etapa ${s('name')} no funil`;
      return `${who} renomeou a etapa ${s('from')} para ${s('to')}`;
    case 'stage.delete':
      return `${who} excluiu a etapa ${s('name')} do funil`;
    // 11-bot
    case 'group.bot':
      return d.agent
        ? `${who} escolheu o bot ${s('agent')} para um grupo`
        : `${who} tirou o bot de um grupo`;
    case 'bot_agent.create':
      return `${who} criou o bot ${s('name')}`;
    case 'bot_agent.update':
      return `${who} alterou o bot ${s('name')}`;
    case 'bot_agent.delete':
      return `${who} excluiu o bot ${s('name')}`;
    // 54-number-bot
    case 'number.bot':
      if (!d.agent) return `${who} tirou o bot ${s('from')} do número ${s('label')}`;
      return d.from
        ? `${who} trocou o bot do número ${s('label')}: de ${s('from')} para ${s('agent')}`
        : `${who} escolheu o bot ${s('agent')} para o número ${s('label')}`;
    // until 54-number-bot; old rows stay readable
    case 'bot_agent.numbers': {
      const list = (k: string) => (Array.isArray(d[k]) ? (d[k] as unknown[]).map(String) : []);
      const parts = [
        list('linked').length ? `ligou ${list('linked').join(', ')}` : '',
        list('unlinked').length ? `desligou ${list('unlinked').join(', ')}` : '',
      ].filter(Boolean);
      return parts.length
        ? `${who} mudou os números do bot ${s('name')}: ${parts.join('; ')}`
        : `${who} mudou os números do bot ${s('name')}`;
    }
    // 50-bot-builder
    case 'bot_builder.apply':
    case 'bot_builder.undo': {
      const list = (k: string) => (Array.isArray(d[k]) ? (d[k] as unknown[]).map(String) : []);
      const undo = item.action === 'bot_builder.undo';
      const part = (verb: string, k: string) =>
        list(k).length ? `${verb} ${list(k).join(', ')}` : '';
      const parts = (
        undo
          ? [part('excluiu', 'deleted'), part('restaurou', 'restored')]
          : [part('criou', 'created'), part('alterou', 'changed')]
      ).filter(Boolean);
      const what = undo ? 'desfez uma aplicação do builder' : 'aplicou uma proposta do builder';
      return `${who} ${what}${parts.length ? `: ${parts.join('; ')}` : ''}`;
    }
    // 13-ai-agents, 18-ai-tools
    case 'ai_connection.create':
      return `${who} criou a conexão de IA ${s('name')}`;
    case 'ai_connection.update':
      return `${who} alterou uma conexão de IA`;
    case 'ai_connection.delete':
      return `${who} excluiu a conexão de IA ${s('name')}`;
    case 'ai_agent.create':
      return d.duplicateOf
        ? `${who} duplicou um agente de IA como ${s('name')}`
        : `${who} criou o agente de IA ${s('name')}`;
    case 'ai_agent.update':
      return `${who} alterou o agente de IA ${s('name')}`;
    case 'ai_agent.delete':
      return `${who} excluiu o agente de IA ${s('name')}`;
    case 'transcription.update':
      if (d.cleared) {
        return d.wasEnabled
          ? `${who} desligou a transcrição de áudio e limpou a conexão`
          : `${who} limpou a conexão da transcrição de áudio`;
      }
      return d.enabled
        ? `${who} ligou a transcrição de áudio com a conexão ${s('connection')}`
        : `${who} desligou a transcrição de áudio`;
    case 'ai_skill.create':
      return `${who} criou a skill ${s('name')}`;
    case 'ai_skill.update':
      return `${who} alterou a skill ${s('name')}`;
    case 'ai_skill.delete':
      return `${who} excluiu a skill ${s('name')}`;
    case 'kb_document.create':
      return `${who} adicionou o documento ${s('title')} à base de conhecimento`;
    case 'kb_document.update':
      return `${who} alterou o documento ${s('title')} da base de conhecimento`;
    case 'kb_document.refresh':
      return `${who} atualizou a página ${s('title')} da base de conhecimento`;
    case 'kb_document.delete':
      return `${who} excluiu o documento ${s('title')} da base de conhecimento`;
    case 'ai_global_skill.create':
      return `${who} criou a skill global ${s('name')}`;
    case 'ai_global_skill.update':
      return `${who} alterou a skill global ${s('name')}`;
    case 'ai_global_skill.delete':
      return `${who} excluiu a skill global ${s('name')}`;
    case 'mcp_server.create':
      return `${who} adicionou o servidor MCP ${s('name')}${where}`;
    case 'mcp_server.update':
      return `${who} alterou o servidor MCP ${s('name')}${where}`;
    case 'mcp_server.delete':
      return `${who} excluiu o servidor MCP ${s('name')}${where}`;
    case 'http_credential.create':
      return `${who} criou a credencial ${s('name')} (${s('host')})${where}`;
    case 'http_credential.update': {
      const parts = (Array.isArray(d.changed) ? d.changed : [])
        .map((c) => CREDENTIAL_PART[String(c)])
        .filter(Boolean)
        .join(', ');
      return `${who} alterou a credencial ${s('name')}${parts ? ` (${parts})` : ''}${where}`;
    }
    case 'http_credential.delete':
      return `${who} excluiu a credencial ${s('name')}${where}`;
    case 'ai_global_mcp.create':
      return `${who} adicionou o servidor MCP global ${s('name')}`;
    case 'ai_global_mcp.update':
      return `${who} alterou o servidor MCP global ${s('name')}`;
    case 'ai_global_mcp.delete':
      return `${who} excluiu o servidor MCP global ${s('name')}`;
    case 'agency_ai_hidden.update':
      return `${who} alterou o que a agência esconde dos agentes de IA`;
    case 'ai_settings.update':
      return `${who} alterou as configurações de IA da instalação`;
    default:
      return `${who}: ${item.action}`;
  }
}

/** "20/12/2026 14:05" in America/Sao_Paulo (criterion 33). */
export function auditTime(iso: string): string {
  return new Date(iso).toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Where the login page may send the user back to (an invite page only). */
export function safeNext(next: string | null): string {
  return next && /^\/invite\/[A-Za-z0-9_-]{1,128}$/.test(next) ? next : '/';
}

// ------------------------------------------------------------------ progressive display (45-default-org)

/** How a level (agencies, companies) is shown: nothing yet, one card, or a list (criteria 9, 10). */
export type LevelLayout = 'empty' | 'single' | 'list';

export const levelLayout = (count: number): LevelLayout =>
  count <= 0 ? 'empty' : count === 1 ? 'single' : 'list';

/** The layout of the account screens from the counts they read (criteria 9-11). */
export function accountsLayout(counts: { agencies?: number; companies?: number }) {
  return {
    agencies: levelLayout(counts.agencies ?? 0),
    companies: levelLayout(counts.companies ?? 0),
  };
}

/** The only company to invite into, so the form hides its select; null when there is a choice (criterion 11). */
export function soleCompany<T extends { id: string }>(list: T[]): T | null {
  return list.length === 1 ? (list[0] ?? null) : null;
}

/** Active companies a person is not in yet; empty hides "Adicionar a empresa" (criterion 11). */
export function companiesToAdd<T extends { id: string }>(
  active: T[],
  person: { companies: { id: string }[] },
): T[] {
  const mine = new Set(person.companies.map((c) => c.id));
  return active.filter((c) => !mine.has(c.id));
}
