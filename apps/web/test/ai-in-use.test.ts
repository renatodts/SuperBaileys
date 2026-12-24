import { describe, expect, it } from 'vitest';
import { inUseText } from '../lib/ai';
import { en, pt } from './tr';

// 46-aiconn-delete criterion 9 and PO condition 1: the 409 reads right in every case.
describe('connection_in_use text', () => {
  const a = (name: string, workspace: string) => ({ name, workspace });
  it('one agent', () => {
    expect(inUseText(pt, { agents: 1, agentNames: [a('Vendas', 'Loja X')] })).toBe(
      'Em uso pelo agente Vendas (Loja X). Troque a conexão antes de excluir.',
    );
  });
  it('several agents', () => {
    expect(inUseText(pt, { agents: 3, agentNames: [a('A', 'X'), a('B', 'X'), a('C', 'Y')] })).toBe(
      'Em uso pelos agentes A (X), B (X) e C (Y). Troque a conexão antes de excluir.',
    );
  });
  it('workspaces only, one and several', () => {
    expect(inUseText(pt, { agents: 0, transcriptions: 1, workspaces: ['Loja X'] })).toBe(
      'Em uso pela transcrição de áudio de Loja X. Troque a conexão antes de excluir.',
    );
    expect(inUseText(pt, { agents: 0, transcriptions: 2, workspaces: ['Loja X', 'Loja Y'] })).toBe(
      'Em uso pela transcrição de áudio de Loja X e Loja Y. Troque a conexão antes de excluir.',
    );
  });
  it('joins the two holders in the language shown', () => {
    const body = {
      agents: 1,
      agentNames: [a('Lia', 'Acme')],
      transcriptions: 1,
      workspaces: ['Acme'],
    };
    expect(inUseText(pt, body)).toContain('Lia (Acme) e pela transcrição');
    expect(inUseText(en, body)).toBe(
      'In use by the agent Lia (Acme) and by the audio transcription of Acme. Change the connection before deleting it.',
    );
    expect(inUseText(en, { ...body, agents: 3 })).toContain('; and by the audio transcription');
  });
  it('both, with "and N more"', () => {
    const names = Array.from({ length: 10 }, (_, i) => a(`A${i}`, 'X'));
    expect(
      inUseText(pt, { agents: 12, agentNames: names, transcriptions: 1, workspaces: ['Loja Y'] }),
    ).toBe(
      `Em uso pelos agentes ${names.map((n) => `${n.name} (X)`).join(', ')} e mais 2; e pela transcrição de áudio de Loja Y. Troque a conexão antes de excluir.`,
    );
  });
  it('an older api body with counts only', () => {
    expect(inUseText(pt, { agents: 2 })).toBe(
      'Em uso por 2 agentes. Troque a conexão antes de excluir.',
    );
    expect(inUseText(pt, { agents: 0, transcriptions: 1 })).toBe(
      'Em uso pela transcrição de áudio de 1 workspace. Troque a conexão antes de excluir.',
    );
  });
  it('in Personal it names no workspace, except an archived one (121-ai-connections-layout)', () => {
    const body = {
      agents: 1,
      agentNames: [a('Vendas', 'Loja X')],
      transcriptions: 1,
      workspaces: ['Loja X'],
    };
    expect(inUseText(pt, body, 'workspace', true)).toBe(
      'Em uso pelo agente Vendas e pela transcrição de áudio. Escolha outra conexão antes de desativar.',
    );
    expect(
      inUseText(
        pt,
        { agents: 1, agentNames: [a('Vendas', 'Loja Z')], archived: ['Loja Z'] },
        'all',
        true,
      ),
    ).toBe(
      'Em uso pelo agente Vendas (Loja Z). Troque a conexão antes de excluir. Loja Z está arquivado: para desarquivar, mude o modo de operação para Workspaces.',
    );
  });
  it('taken from one workspace, it says to choose another there', () => {
    const body = { agents: 1, agentNames: [a('Vendas', 'Loja X')] };
    expect(inUseText(pt, body, 'workspace')).toBe(
      'Em uso pelo agente Vendas (Loja X). Peça a um admin do workspace para escolher outra conexão antes.',
    );
    expect(inUseText(pt, { ...body, archived: ['Loja X'] })).toContain(
      'antes de excluir. Loja X está arquivado: desarquive antes.',
    );
  });
});
