import { describe, expect, it } from 'vitest';
import * as route from '../app/api/[...path]/route';
import {
  type AccountDetails,
  accountErrorText,
  accountStats,
  auditSentence,
  auditTime,
  inviteLink,
  limitText,
  parseLimitInput,
  permissionText,
  safeNext,
  workspacesToAdd,
} from '../lib/accounts';
import { forward } from '../lib/proxy';
import { pt } from './tr';

describe('account wording (05-accounts)', () => {
  it('limit messages (criteria 13, 14)', () => {
    expect(limitText(pt, 'users', 2)).toBe(
      'Limite de pessoas atingido (2). Fale com o administrador da plataforma.',
    );
    expect(accountErrorText(pt, 'limit_reached', { limit: 'numbers', max: 1 })).toBe(
      'Limite de números do WhatsApp atingido (1). Fale com o administrador da plataforma.',
    );
  });

  it('error sentences the plan quotes (criteria 5, 19, 23, 25, 26)', () => {
    expect(accountErrorText(pt, 'already_member')).toBe('Essa pessoa já tem esse acesso.');
    expect(accountErrorText(pt, 'expired')).toBe(
      'Este convite expirou, já foi usado ou foi cancelado. Peça um novo a quem convidou você.',
    );
    expect(accountErrorText(pt, 'wrong_account', { email: 'a@b.com' })).toBe(
      'Este convite é para a@b.com. Saia e entre com essa conta.',
    );
  });

  it('reads limit inputs (criterion 5)', () => {
    expect(parseLimitInput('')).toBeNull();
    expect(parseLimitInput('0')).toBe(0);
    expect(parseLimitInput('12')).toBe(12);
    expect(parseLimitInput('-1')).toBe('invalid');
    expect(parseLimitInput('1.5')).toBe('invalid');
  });

  it('links and the login return path (criterion 26)', () => {
    expect(inviteLink('https://painel.x', 'abc')).toBe('https://painel.x/invite/abc');
    expect(safeNext('/invite/abc_DEF-1')).toBe('/invite/abc_DEF-1');
    const link = '/c/5b8f3c52-6a1e-4a55-8f1b-0b6f2f3c9f11';
    expect(safeNext(link)).toBe(link);
    expect(safeNext(`/${link}`)).toBe('/');
    expect(safeNext(`${link}/../../admin`)).toBe('/');
    expect(safeNext('/settings/platform')).toBe('/settings/platform');
    expect(safeNext('/settings/platform/../../x')).toBe('/');
    expect(safeNext('https://evil.com')).toBe('/');
    expect(safeNext('//evil.com/invite/x')).toBe('/');
    expect(safeNext(null)).toBe('/');
  });

  it('audit sentences and time (criterion 33)', () => {
    const base = {
      id: '1',
      at: '2026-12-20T17:05:00Z',
      workspace: null,
      targetType: 'x',
      targetId: null,
    };
    expect(
      auditSentence(pt, {
        ...base,
        actorName: 'Ana',
        action: 'invitation.created',
        detail: { email: 'bruno@ex.com', role: 'agent', workspaceName: 'Loja Centro' },
      }),
    ).toBe('Ana convidou bruno@ex.com como Atendente em Loja Centro');
    expect(
      auditSentence(pt, {
        ...base,
        actorName: 'Ana',
        action: 'workspace.renamed',
        detail: { from: 'A', to: 'B' },
      }),
    ).toBe('Ana renomeou o workspace A para B');
    // rows of before 118-workspaces-only stay readable
    const old = (action: string, detail: Record<string, unknown>) =>
      auditSentence(pt, { ...base, actorName: 'Ana', action, detail });
    expect(old('instance.mode_changed', { from: 'agencies', to: 'business' })).toBe(
      'Ana mudou o modo de operação de Várias organizações para Workspaces',
    );
    expect(old('invitation.created', { email: 'b@ex.com', role: 'master' })).toContain(
      'como Master da organização',
    );
    expect(auditTime(pt, '2026-12-20T17:05:00Z')).toBe('20/12/2026, 14:05');
  });
});

describe('proxy methods (criterion 35, break H3)', () => {
  it('exports PATCH, PUT and DELETE and forwards them with body and CSRF header', async () => {
    expect(typeof route.PATCH).toBe('function');
    expect(typeof route.PUT).toBe('function');
    expect(typeof route.DELETE).toBe('function');
    for (const method of ['PATCH', 'PUT', 'DELETE']) {
      const box: { init?: RequestInit } = {};
      const fake = (async (_url: URL, init: RequestInit) => {
        box.init = init;
        return new Response(null, { status: 204 });
      }) as unknown as typeof fetch;
      const req = new Request('http://panel.example/api/account/invitations/1', {
        method,
        headers: { 'x-sb-csrf': '1', 'content-type': 'application/json' },
        body: '{"a":1}',
      });
      const res = await forward(req, ['account', 'invitations', '1'], 'http://api:3001', fake);
      expect(res.status).toBe(204);
      expect(box.init?.method).toBe(method);
      expect(new Headers(box.init?.headers).get('x-sb-csrf')).toBe('1');
      expect(box.init?.body).toBeTruthy();
    }
  });
});

describe('29-accounts-security wording', () => {
  it('texts for the new codes (criteria 7, 14)', () => {
    expect(accountErrorText(pt, 'master_ended')).toBe(
      'Este convite não vale mais. Peça um novo a quem convidou você.',
    );
    expect(accountErrorText(pt, 'workspace_archived')).toBe(
      'Este convite não pode ser aceito agora porque o workspace foi arquivado. Fale com quem convidou você.',
    );
    expect(accountErrorText(pt, 'last_admin')).toBe(
      'Este workspace precisa de pelo menos um admin. Torne outra pessoa admin primeiro.',
    );
    expect(accountErrorText(pt, 'too_many_attempts')).toBe(
      'Muitas tentativas. Tente de novo em alguns minutos.',
    );
  });
});

describe('the workspaces a person can still join (45-default-org criterion 11)', () => {
  it('lists only the active workspaces a person is not in', () => {
    const active = [{ id: 'a' }, { id: 'b' }];
    expect(workspacesToAdd(active, { workspaces: [{ id: 'a' }] })).toEqual([{ id: 'b' }]);
    expect(workspacesToAdd(active, { workspaces: [{ id: 'a' }, { id: 'b' }] })).toEqual([]);
    expect(workspacesToAdd(active, { workspaces: [] })).toEqual(active);
  });
});

describe('90-account-list', () => {
  const account: AccountDetails = {
    id: '1',
    name: 'Ana',
    email: 'ana@x.com',
    isSuperAdmin: false,
    createdAt: '2026-12-01T15:00:00Z',
    workspaces: [],
    stats: { lastSignInAt: null, sessions: 0, openConversations: 2, messagesSent: 1234 },
  };

  it('says every permission in words (criterion 1)', () => {
    expect((['super', 'admin', 'agent', null] as const).map((p) => permissionText(pt, p))).toEqual([
      'Super-admin',
      'Admin do workspace',
      'Atendente',
      'Sem acesso',
    ]);
  });

  it('shows the numbers, and "Never" with no sign-in (criterion 5)', () => {
    expect(accountStats(pt, account)).toEqual([
      ['Conta criada', '01/12/2026'],
      ['Último login', 'Nunca'],
      ['Sessões ativas', '0'],
      ['Conversas em aberto', '2'],
      ['Mensagens enviadas em 30 dias', '1.234'],
    ]);
  });
});
