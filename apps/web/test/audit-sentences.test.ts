import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type AuditItem, auditSentence } from '../lib/accounts';
import { en, pt } from './tr';

// 19-agent-docs criteria 22-23: every audit action the code writes has a sentence in
// the audit log. The actions are read from the source, so no list is kept by hand.

const root = join(import.meta.dirname, '..', '..', '..');

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** Every quoted `'<entity>.<verb>'` inside an `action:` expression (ternaries included). */
export function auditActions(code: string): string[] {
  const out = new Set<string>();
  for (const m of code.matchAll(/\baction:\s*([^,}\n]+(?:\n\s*[?:][^,}\n]+)*)/g)) {
    for (const q of (m[1] as string).matchAll(/'([a-z_]+\.[a-z_]+)'/g)) out.add(q[1] as string);
  }
  return [...out];
}

const item = (action: string): AuditItem => ({
  id: '00000000-0000-4000-8000-000000000001',
  at: '2026-12-21T10:00:00.000Z',
  workspace: null,
  actorName: 'Renato',
  action,
  targetType: 'x',
  targetId: null,
  detail: {},
});

const raw = (action: string) =>
  [pt, en].some((tr) => auditSentence(tr, item(action)) === `Renato: ${action}`);

describe('auditActions', () => {
  it('reads literals, ternaries and row lists', () => {
    const code = [
      "audit(tx, a, { action: 'deal.create', detail: {} });",
      "rows.push({ action: 'deal.move', detail: { from } });",
      "x = { action: on ? 'contact.bot_on' : 'contact.bot_off' };",
      "y = {\n  action:\n    status === 'archived' ? 'workspace.archived' : 'workspace.unarchived',\n};",
      "z = { action: r.action, kind: 'not.an_action' };",
    ].join('\n');
    expect(auditActions(code).sort()).toEqual([
      'contact.bot_off',
      'contact.bot_on',
      'deal.create',
      'deal.move',
      'workspace.archived',
      'workspace.unarchived',
    ]);
  });
});

describe('audit log sentences', () => {
  const files = ['apps', 'packages'].flatMap((top) =>
    readdirSync(join(root, top))
      .map((d) => join(root, top, d, 'src'))
      .filter((d) => {
        try {
          return statSync(d).isDirectory();
        } catch {
          return false;
        }
      })
      .flatMap((d) => sources(d)),
  );
  const actions = [...new Set(files.flatMap((f) => auditActions(readFileSync(f, 'utf8'))))].sort();

  it('finds the actions the code writes', () => {
    expect(actions.length).toBeGreaterThanOrEqual(61);
    expect(actions).toContain('workspace.archived');
    expect(actions).toContain('deal.move');
  });

  it('has a sentence for every one, in both languages (no raw "<name>: <action>")', () => {
    expect(actions.filter(raw)).toEqual([]);
  });

  it('says what happened with the detail the row holds', () => {
    const s = (action: string, detail: Record<string, unknown>) =>
      auditSentence(pt, { ...item(action), detail });
    expect(s('deal.create', { title: 'Plano anual', stage: 'Novo' })).toBe(
      'Renato criou o negócio em Novo',
    );
    expect(s('ai_connection.delete', { name: 'LiteLLM' })).toBe(
      'Renato excluiu a conexão de IA LiteLLM',
    );
    expect(s('stage.update', { from: 'Novo', to: 'Entrada' })).toBe(
      'Renato renomeou a etapa Novo para Entrada',
    );
    // 41-base-components criterion 12: a move by `after` (null = first)
    expect(s('stage.update', { name: 'Proposta', after: null })).toBe(
      'Renato moveu a etapa Proposta no funil',
    );
    expect(s('custom_field.update', { key: 'cidade', after: 'cpf' })).toBe(
      'Renato mudou a ordem do campo cidade',
    );
    expect(s('custom_field.update', { key: 'cidade', label: 'Cidade' })).toBe(
      'Renato alterou o campo cidade',
    );
    // 63-sales-pipelines: funnels, and the deal fields, whose action is built from the owner's name
    expect(s('pipeline.create', { name: 'Pós' })).toBe('Renato criou o funil Pós');
    expect(s('pipeline.update', { from: 'Pós', to: 'Depois' })).toBe(
      'Renato renomeou o funil Pós para Depois',
    );
    expect(s('pipeline.update', { name: 'Pós', after: null })).toBe(
      'Renato mudou a ordem do funil Pós',
    );
    expect(s('pipeline.update', { name: 'Pós', isDefault: true })).toBe(
      'Renato tornou o funil Pós o padrão',
    );
    expect(s('pipeline.delete', { name: 'Pós' })).toBe('Renato excluiu o funil Pós');
    expect(s('deal_field.create', { key: 'k', label: 'Origem', type: 'text' })).toBe(
      'Renato criou o campo de negócio Origem',
    );
    expect(s('deal_field.update', { key: 'k', after: null })).toBe(
      'Renato mudou a ordem do campo de negócio k',
    );
    expect(s('deal_field.update', { key: 'k', label: 'X' })).toBe(
      'Renato alterou o campo de negócio k',
    );
    expect(s('deal_field.delete', { key: 'k', label: 'Origem', deals: 2 })).toBe(
      'Renato excluiu o campo de negócio Origem',
    );
    expect(s('bot_agent.numbers', { name: 'Recepção', linked: ['Loja'], unlinked: [] })).toBe(
      'Renato mudou os números do bot Recepção: ligou Loja',
    );
    expect(s('number.bot', { label: 'Loja', agent: 'Recepção', from: null })).toBe(
      'Renato escolheu o bot Recepção para o número Loja',
    );
    expect(s('number.bot', { label: 'Loja', agent: 'Vendas', from: 'Recepção' })).toBe(
      'Renato trocou o bot do número Loja: de Recepção para Vendas',
    );
    expect(s('number.removed', { label: 'Loja', last4: '1234' })).toBe(
      'Renato removeu o número do WhatsApp Loja (final 1234) e o histórico dele',
    );
    expect(s('number.removed', { label: 'Loja', last4: null })).toBe(
      'Renato removeu o número do WhatsApp Loja e o histórico dele',
    );
    expect(s('number.bot', { label: 'Loja', agent: null, from: 'Vendas' })).toBe(
      'Renato tirou o bot Vendas do número Loja',
    );
    expect(s('contact.bot', { from: false, to: true })).toBe(
      'Renato desligou o bot para um contato',
    );
  });

  it('an admin stepping down or leaving reads as their own act (29-accounts-security criterion 19)', () => {
    const s = (action: string, detail: Record<string, unknown>) =>
      auditSentence(pt, { ...item(action), detail });
    expect(
      s('member.role_changed', {
        name: 'Renato',
        role: 'agent',
        workspaceName: 'Loja',
        self: true,
      }),
    ).toBe('Renato passou a ser Atendente em Loja');
    expect(s('member.removed', { name: 'Renato', workspaceName: 'Loja', self: true })).toBe(
      'Renato saiu de Loja',
    );
    // someone else's change keeps the old sentences
    expect(s('member.role_changed', { name: 'Ana', role: 'agent', workspaceName: 'Loja' })).toBe(
      'Renato definiu Ana como Atendente em Loja',
    );
    expect(s('member.removed', { name: 'Ana', workspaceName: 'Loja' })).toBe(
      'Renato removeu Ana de Loja',
    );
  });
});

// 46-aiconn-delete: a cleared transcription connection reads as cleared, not as switched off
describe('transcription.update with cleared', () => {
  const s = (detail: Record<string, unknown>) =>
    auditSentence(pt, { ...item('transcription.update'), detail });
  it('names the clear first', () => {
    expect(s({ enabled: false, connection: null, cleared: true })).toBe(
      'Renato limpou a conexão da transcrição de áudio',
    );
    expect(s({ enabled: false, connection: null, cleared: true, wasEnabled: true })).toBe(
      'Renato desligou a transcrição de áudio e limpou a conexão',
    );
    expect(s({ enabled: false, connection: null })).toBe('Renato desligou a transcrição de áudio');
  });
});
