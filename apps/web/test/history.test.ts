import { describe, expect, it } from 'vitest';
import {
  type HistoryProgress,
  historyBroughtText,
  historyFailedHint,
  historyFailedText,
  historyLineText,
  historyLive,
  historyPendingText,
  historyRequestsText,
  historyStateText,
} from '../lib/history';
import { pt } from './tr';

// 28-history-progress criteria 12-15, 18: the words of the history sync block.

const base: HistoryProgress = {
  numberId: 'n',
  state: 'none',
  conversations: 0,
  messages: 0,
  lastBatchAt: null,
  pending: 0,
  failed: 0,
  requestsUsed: 12,
  requestsPerHour: 40,
  adminPerHour: 20,
  waitCap: null,
  nextWindowAt: null,
};

describe('history sync texts', () => {
  it('names each state, with the cap the wait is held to', () => {
    expect(historyStateText(pt, { ...base, state: 'running' })).toBe('Sincronizando…');
    expect(historyStateText(pt, { ...base, state: 'waiting', requestsUsed: 20, waitCap: 20 })).toBe(
      'Em espera: limite por hora atingido (20 de 20 pedidos)',
    );
    expect(historyStateText(pt, { ...base, state: 'paused' })).toBe(
      'Pausada: número do WhatsApp desconectado',
    );
    expect(historyStateText(pt, { ...base, state: 'done' })).toBe('Concluído');
    expect(historyStateText(pt, { ...base, state: 'error' })).toBe('Concluído com falhas');
    expect(historyStateText(pt, base)).toBe('Nenhum histórico sincronizado ainda');
  });

  it('uses the singular for 1 (criterion 18)', () => {
    expect(historyBroughtText(pt, { conversations: 1, messages: 1 })).toBe(
      '1 conversa · 1 mensagem trazida',
    );
    expect(historyBroughtText(pt, { conversations: 12, messages: 340 })).toBe(
      '12 conversas · 340 mensagens trazidas',
    );
    expect(historyBroughtText(pt, { conversations: 0, messages: 0 })).toBe(
      '0 conversas · 0 mensagens trazidas',
    );
    expect(historyPendingText(pt, 1)).toBe('1 conversa aguardando sincronização');
    expect(historyPendingText(pt, 3)).toBe('3 conversas aguardando sincronização');
    expect(historyFailedText(pt, 1)).toBe('1 conversa sem resposta do celular nas últimas 24 h');
    expect(historyFailedText(pt, 5)).toBe('5 conversas sem resposta do celular nas últimas 24 h');
  });

  it('shows the hour budget, the card line, and the retry hint only to managers', () => {
    expect(historyRequestsText(pt, base)).toBe('Pedidos ao celular na última hora: 12 de 40');
    expect(historyLineText(pt, { ...base, state: 'done', conversations: 1 })).toBe(
      'Histórico: Concluído · 1 conversa',
    );
    expect(historyLineText(pt, { ...base, state: 'none', conversations: 0 })).toBe(
      'Nenhum histórico sincronizado ainda',
    );
    expect(historyFailedHint(pt, false)).toBe('Confira se o celular está ligado e com internet');
    expect(historyFailedHint(pt, true)).toContain('peça de novo em Sincronizar histórico recente.');
  });

  it('keeps refetching only while running or waiting (criterion 15)', () => {
    expect(historyLive({ state: 'running' })).toBe(true);
    expect(historyLive({ state: 'waiting' })).toBe(true);
    expect(historyLive({ state: 'done' })).toBe(false);
    expect(historyLive({ state: 'paused' })).toBe(false);
  });
});
