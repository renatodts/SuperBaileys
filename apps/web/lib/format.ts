import { END_REASON } from './bots';
import { dealEventText } from './deal-step';
import type { InboxView, TimelineItem } from './types';

// Panel wording in Portuguese (03-inbox). Pure functions, covered by test/format.test.ts.

export const VIEWS: { id: InboxView; label: string }[] = [
  { id: 'mine', label: 'Minhas' },
  { id: 'waiting', label: 'Aguardando' },
  { id: 'all', label: 'Todas' },
  { id: 'resolved', label: 'Resolvidas' },
  { id: 'groups', label: 'Grupos' },
];

export const STATUS_LABEL: Record<string, string> = {
  waiting: 'Aguardando',
  open: 'Em atendimento',
  resolved: 'Resolvida',
};

/** Number session status in Portuguese (criterion 32). */
export const NUMBER_STATUS: Record<string, string> = {
  idle: 'Parado',
  qr: 'Aguardando QR',
  pairing_code: 'Aguardando código',
  connecting: 'Conectando',
  connected: 'Conectado',
  reconnecting: 'Reconectando',
  disconnected: 'Desconectado',
  logged_out: 'Deslogado',
  forbidden: 'Bloqueado pelo WhatsApp',
  qr_expired: 'QR expirado',
};

export const numberStatusLabel = (s: string) => NUMBER_STATUS[s] ?? s;

const botName = (n: string | undefined) => (n ? `Bot ${n}` : 'Bot');

/** The history line of a conversation event (criterion 28). */
export function eventText(e: TimelineItem['event']): string {
  const actor = e?.actorName ?? 'Alguém';
  switch (e?.event) {
    case 'take':
      return `${actor} assumiu a conversa`;
    case 'transfer':
      return `${actor} transferiu para ${e.targetName ?? 'outro atendente'}`;
    case 'release':
      return `${actor} devolveu para a fila`;
    // 58-inbox-queues criteria 5, 16, 20
    case 'queue':
      return `${actor} transferiu para a fila ${e.queueName ?? ''}`;
    case 'assign':
      return `${e.targetName ?? 'Alguém'} recebeu a conversa pela fila ${e.queueName ?? ''}`;
    case 'unattended':
      return `${e.targetName ?? 'A pessoa'} não abriu a conversa, que voltou para a fila`;
    // 60-contact-merge criterion 11
    case 'join':
      return e.targetName
        ? `${actor} juntou outra conversa deste cliente, que estava com ${e.targetName}`
        : `${actor} juntou outra conversa deste cliente`;
    // 61-crm-tools criterion 3
    case 'start':
      return `${actor} iniciou a conversa`;
    case 'resolve':
      return `${actor} resolveu a conversa`;
    // 12-bot-resolve criterion 16
    case 'bot_on':
      return `${actor} ligou o bot nesta conversa`;
    case 'bot_off':
      return `${actor} desligou o bot nesta conversa`;
    // 11-bot criterion 31
    case 'bot_start':
      return `${botName(e.agentName)} começou a atender`;
    // 51-http-integrations criterion 26
    case 'bot_webhook':
      return `Fluxo iniciado pelo webhook ${e.webhook ?? ''}`;
    case 'bot_end':
      return `${botName(e.agentName)} saiu: ${END_REASON[String(e.reason)] ?? 'saiu da conversa'}`;
    // 16-ai-step criteria 24, 28
    case 'bot_route':
      return e.route === 'sem_decisao'
        ? `${botName(e.agentName)}: IA ${e.aiAgentName ?? ''} ficou sem decisão`
        : `${botName(e.agentName)}: IA ${e.aiAgentName ?? ''} escolheu a rota ${e.route ?? ''}`;
    case 'bot_bridge':
      return `${botName(e.agentName)}: passou para o fluxo ${e.to ?? ''}`;
    // 18-ai-tools criterion 11
    case 'bot_tools':
      return `Bot · ${e.aiAgentName ?? ''} usou: ${(e.tools ?? []).join(', ')}`;
    // 51-http-integrations criterion 18
    case 'bot_http':
      return `Requisição HTTP a ${e.site ?? ''}: ${e.error ?? e.status ?? ''}`;
    // 57-flow-deal-step criterion 12
    case 'bot_deal':
      return `${botName(e.agentName)} ${dealEventText(e)}`;
    default:
      return 'Atualização da conversa';
  }
}

function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** What a timeline bubble shows for a message kind without its text (criterion 15). */
export function kindLabel(m: {
  kind: string;
  media?: { seconds?: number; fileName?: string } | null;
  special?: { type: string } | null;
}): string | null {
  // its card says that only the phone shows it
  if (m.special?.type === 'phone_only') return null;
  switch (m.kind) {
    case 'text':
    case 'note':
    case 'event':
      return null;
    case 'image':
      return '[Imagem]';
    case 'video':
      return '[Vídeo]';
    case 'audio':
      return m.media?.seconds !== undefined ? `[Áudio ${duration(m.media.seconds)}]` : '[Áudio]';
    case 'document':
      return m.media?.fileName ? `[Documento] ${m.media.fileName}` : '[Documento]';
    case 'sticker':
      return '[Figurinha]';
    case 'location':
      return '[Localização]';
    case 'contact':
      return '[Contato]';
    default:
      return '[Mensagem não suportada]';
  }
}

export const DELIVERY_LABEL: Record<string, string> = {
  pending: 'Enviando',
  sent: 'Enviada',
  delivered: 'Entregue',
  read: 'Lida',
  failed: 'Falhou',
};

/** Failure reasons of a planned bot message the bot stopped (43-bot-typing criterion 14). */
export const BOT_STOPPED_REASONS = new Set(['bot_cancelled', 'bot_expired', 'bot_reevaluated']);

/** A planned AI reply struck because the customer wrote first (56-bot-reevaluate criterion 14). */
export const REEVALUATED = 'bot_reevaluated';

/** The line under a planned bot message that never left. */
export const botStoppedText = (reason: string) =>
  reason === REEVALUATED
    ? 'Reavaliado · cliente escreveu antes do envio'
    : 'Não enviada: o bot parou nesta conversa';

/**
 * The line under a planned bot message (43-bot-typing criterion 14): the wait counting down, then
 * "typing", then null once due (the usual pending label takes over; never a count below 0:00).
 */
export function botSayLabel(say: { typingAt: string; dueAt: string }, now: number): string | null {
  const typingAt = Date.parse(say.typingAt);
  const dueAt = Date.parse(say.dueAt);
  if (now >= dueAt) return null;
  if (now >= typingAt) return 'Bot digitando…';
  const left = Math.max(1, Math.ceil((typingAt - now) / 1000));
  return `Bot aguardando · responde em ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

/** Error codes from the api, as the panel says them. */
export function errorText(code: string | undefined, ownerName?: string | null): string {
  switch (code) {
    case 'already_owned':
    case 'not_owner':
      return `${ownerName ?? 'Outra pessoa'} já está atendendo esta conversa.`;
    case 'no_recipient':
      return 'Este contato não tem um número do WhatsApp para responder.';
    case 'not_in_group':
      return 'Este número não está mais no grupo.';
    case 'admins_only':
      return 'Só administradores podem enviar mensagens neste grupo.';
    case 'invalid_mentions':
      return 'Alguém mencionado não está no grupo. Escolha de novo pela lista do @.';
    case 'invalid_poll':
      return 'Escreva a pergunta e de 2 a 12 respostas diferentes, com até 100 letras cada.';
    case 'group_conversation':
      return 'Em grupos, o bot é escolhido no painel do grupo.';
    case 'invalid_group_bot':
      return 'Revise o bot do grupo: até 10 palavras-chave, de 2 a 40 letras cada.';
    case 'invalid_agent':
      return 'Esse fluxo não existe mais. Escolha outro.';
    case 'not_on_demand':
      return 'Este arquivo não está mais esperando para ser baixado.';
    case 'history_exhausted':
      return 'Não há mensagens mais antigas no WhatsApp.';
    case 'history_unavailable':
      return 'Não dá para buscar mensagens anteriores desta conversa agora.';
    case 'not_connected':
      return 'O número está desconectado. Conecte-o e tente de novo.';
    case 'invalid_request':
      return 'A mensagem precisa ter entre 1 e 4096 caracteres.';
    case 'forbidden':
      return 'Você não tem permissão para isso.';
    case 'invalid_assignee':
      return 'Essa pessoa não atende esta empresa.';
    case 'invalid_queue':
      return 'Essa fila não existe mais. Atualize a página.';
    case 'not_open':
      return 'A conversa não está em atendimento.';
    case 'already_resolved':
      return 'A conversa já foi resolvida.';
    case 'unauthenticated':
      return 'Sua sessão terminou. Entre de novo.';
    case 'too_large':
      return 'Arquivo acima de 16 MB';
    case 'unsupported_type':
      return 'Esse tipo de arquivo não pode ser enviado assim. Envie como documento.';
    case 'unsupported_audio':
      return 'Não foi possível converter o áudio. Tente gravar de novo.';
    case 'busy':
      return 'O servidor está ocupado convertendo arquivos. Tente de novo em instantes.';
    case 'unsupported_video':
      return 'Não foi possível converter o vídeo. Ele ficou como documento: confira e envie de novo.';
    case 'unsupported_sticker':
      return 'Não foi possível fazer a figurinha. O arquivo vai de outro jeito: confira e envie de novo.';
    case 'duplicate_client_message_id':
      return 'Esta mensagem já foi enviada. Tente de novo.';
    default:
      return 'Algo deu errado. Tente de novo.';
  }
}

export function timeLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

export const contactLabel = (c: { name: string | null; phone: string | null }) =>
  c.name || (c.phone ? `+${c.phone}` : 'Contato sem nome');

/** A conversation's title: the contact, or the group's name (24-wa-groups criterion 5). */
export const conversationLabel = (c: {
  contact: { name: string | null; phone: string | null } | null;
  group: { subject: string | null } | null;
}) => (c.group ? c.group.subject || 'Grupo' : c.contact ? contactLabel(c.contact) : 'Conversa');

/** Upload cap shown and enforced in the composer (04-inbox-media criteria 15, 21). */
export const UPLOAD_MAX_BYTES = 16 * 1024 * 1024;

/** A file size as people read it: "820 KB", "1,2 MB" (criterion 14). */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1).replace('.', ',')} MB`;
}

/** What a media bubble says instead of the file (criterion 8); null when the file shows. */
export function mediaStateText(media: TimelineItem['media']): string | null {
  if (!media) return null;
  switch (media.status) {
    case 'stored':
      return null;
    case 'pending':
      return 'Baixando mídia…';
    case 'too_large':
      return 'Mídia indisponível – arquivo grande demais, veja no celular';
    case 'on_demand':
      return null;
    default:
      return 'Mídia indisponível – veja no celular';
  }
}

/**
 * The button of a file that is not here yet (59-inbox-media-v2 criterion 4), or null when it cannot
 * be asked for. The hint shows only after a failure.
 */
export function mediaFetchText(
  media: TimelineItem['media'],
): { button: string; hint: string | null } | null {
  if (!media?.canFetch) return null;
  return media.status === 'failed'
    ? {
        button: 'Tentar de novo',
        hint: 'Não foi possível baixar. Deixe o WhatsApp aberto no celular e tente de novo.',
      }
    : { button: 'Baixar', hint: null };
}
