import type { InboxView, TimelineItem } from './types';

// Panel wording in Portuguese (03-inbox). Pure functions, covered by test/format.test.ts.

export const VIEWS: { id: InboxView; label: string }[] = [
  { id: 'mine', label: 'Minhas' },
  { id: 'waiting', label: 'Aguardando' },
  { id: 'all', label: 'Todas' },
  { id: 'resolved', label: 'Resolvidas' },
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
    case 'resolve':
      return `${actor} resolveu a conversa`;
    default:
      return 'Atualização da conversa';
  }
}

function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** What a timeline bubble shows for a message kind without its text (criterion 15). */
export function kindLabel(m: Pick<TimelineItem, 'kind' | 'media'>): string | null {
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

/** Error codes from the api, as the panel says them. */
export function errorText(code: string | undefined, ownerName?: string | null): string {
  switch (code) {
    case 'already_owned':
    case 'not_owner':
      return `${ownerName ?? 'Outra pessoa'} já está atendendo esta conversa.`;
    case 'no_recipient':
      return 'Este contato não tem um número do WhatsApp para responder.';
    case 'invalid_request':
      return 'A mensagem precisa ter entre 1 e 4096 caracteres.';
    case 'forbidden':
      return 'Você não tem permissão para isso.';
    case 'invalid_assignee':
      return 'Essa pessoa não atende esta empresa.';
    case 'not_open':
      return 'A conversa não está em atendimento.';
    case 'already_resolved':
      return 'A conversa já foi resolvida.';
    case 'unauthenticated':
      return 'Sua sessão terminou. Entre de novo.';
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
