/**
 * The texts of a number's history sync block (28-history-progress criteria 12-14, 16, 18). The
 * state itself is decided by the api (`historyProgressOf` in `@superbaileys/db`); this only words it.
 */

export type HistoryProgressState = 'none' | 'running' | 'waiting' | 'paused' | 'done' | 'error';

export interface HistoryProgress {
  numberId: string;
  state: HistoryProgressState;
  conversations: number;
  messages: number;
  lastBatchAt: string | null;
  pending: number;
  failed: number;
  requestsUsed: number;
  requestsPerHour: number;
  adminPerHour: number;
  waitCap: number | null;
  nextWindowAt: string | null;
}

export const HISTORY_PROGRESS_ERROR = 'Não foi possível carregar o progresso do histórico.';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function historyStateText(p: HistoryProgress): string {
  switch (p.state) {
    case 'running':
      return 'Sincronizando…';
    case 'waiting':
      return `Em espera: limite por hora atingido (${p.requestsUsed} de ${p.waitCap ?? p.requestsPerHour} pedidos)`;
    case 'paused':
      return 'Pausada: número desconectado';
    case 'done':
      return 'Concluída';
    case 'error':
      return 'Concluída com falhas';
    default:
      return 'Nenhum histórico sincronizado ainda';
  }
}

/** "<n> conversas · <m> mensagens trazidas", singular for 1 (criterion 18). */
export const historyBroughtText = (p: Pick<HistoryProgress, 'conversations' | 'messages'>) =>
  `${plural(p.conversations, 'conversa', 'conversas')} · ${plural(p.messages, 'mensagem trazida', 'mensagens trazidas')}`;

/** "Pedidos na última hora: <used> de <per hour>", in the "Detalhes" dialog (48-screen-layout). */
export const historyRequestsText = (p: Pick<HistoryProgress, 'requestsUsed' | 'requestsPerHour'>) =>
  `Pedidos na última hora: ${p.requestsUsed} de ${p.requestsPerHour}`;

/** The number card's one history line: "Histórico: <state> · <n conversas>" (criterion 15). */
export const historyLineText = (p: HistoryProgress) =>
  `Histórico: ${historyStateText(p)} · ${plural(p.conversations, 'conversa', 'conversas')}`;

export const historyPendingText = (n: number) => `${plural(n, 'conversa', 'conversas')} na fila`;

export const historyFailedText = (n: number) =>
  `${plural(n, 'conversa', 'conversas')} sem resposta do celular nas últimas 24 h`;

export const historyFailedHint = (canManage: boolean) =>
  canManage
    ? 'Confira se o celular está ligado e com internet e peça de novo em Sincronizar histórico recente.'
    : 'Confira se o celular está ligado e com internet';

/** "Retoma às HH:MM", in the browser's local time (criterion 13). */
export const historyResumeText = (iso: string) =>
  `Retoma às ${new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;

/** Whether the page keeps refetching every 30 s (criterion 15). */
export const historyLive = (p: Pick<HistoryProgress, 'state'>) =>
  p.state === 'running' || p.state === 'waiting';
