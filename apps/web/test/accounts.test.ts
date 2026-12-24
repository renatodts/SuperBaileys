import { describe, expect, it } from 'vitest';
import * as route from '../app/api/[...path]/route';
import {
  type AccountDetails,
  accountErrorText,
  accountStats,
  agencyAccess,
  auditSentence,
  auditTime,
  companiesToAdd,
  invitableRoles,
  inviteLink,
  limitText,
  parseLimitInput,
  permissionText,
  safeNext,
  slugify,
} from '../lib/accounts';
import { forward } from '../lib/proxy';
import { pt } from './tr';

describe('account wording (05-accounts)', () => {
  it('limit messages (criteria 13, 14)', () => {
    expect(limitText(pt, 'companies', 2)).toBe(
      'Limite de workspaces atingido (2). Fale com o administrador da plataforma.',
    );
    expect(accountErrorText(pt, 'limit_reached', { limit: 'numbers', max: 1 })).toBe(
      'Limite de números do WhatsApp atingido (1). Fale com o administrador da plataforma.',
    );
  });

  it('error sentences the plan quotes (criteria 5, 19, 23, 25, 26)', () => {
    expect(accountErrorText(pt, 'slug_taken')).toBe('Este identificador já está em uso');
    expect(accountErrorText(pt, 'already_member')).toBe('Essa pessoa já tem esse acesso.');
    expect(accountErrorText(pt, 'last_master')).toBe(
      'A organização precisa de pelo menos um master.',
    );
    expect(accountErrorText(pt, 'expired')).toBe(
      'Este convite expirou, já foi usado ou foi cancelado. Peça um novo a quem convidou você.',
    );
    expect(accountErrorText(pt, 'wrong_account', { email: 'a@b.com' })).toBe(
      'Este convite é para a@b.com. Saia e entre com essa conta.',
    );
  });

  it('a company admin may invite only agents (PO Q6)', () => {
    expect(invitableRoles(false)).toEqual(['agent']);
    expect(invitableRoles(true)).toEqual(['master', 'admin', 'agent']);
  });

  it('slug from the name and limit inputs (criterion 5)', () => {
    expect(slugify('Agência São João & Cia')).toBe('agencia-sao-joao-cia');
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
    expect(safeNext('https://evil.com')).toBe('/');
    expect(safeNext('//evil.com/invite/x')).toBe('/');
    expect(safeNext(null)).toBe('/');
  });

  it('audit sentences and time (criterion 33)', () => {
    const base = {
      id: '1',
      at: '2026-12-20T17:05:00Z',
      agency: null,
      targetType: 'x',
      targetId: null,
    };
    expect(
      auditSentence(pt, {
        ...base,
        actorName: 'Ana',
        action: 'invitation.created',
        detail: { email: 'bruno@ex.com', role: 'agent', companyName: 'Loja Centro' },
      }),
    ).toBe('Ana convidou bruno@ex.com como Atendente em Loja Centro');
    expect(
      auditSentence(pt, {
        ...base,
        actorName: 'Ana',
        action: 'company.renamed',
        detail: { from: 'A', to: 'B' },
      }),
    ).toBe('Ana renomeou o workspace A para B');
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
    expect(accountErrorText(pt, 'agency_blocked')).toBe(
      'Este convite não pode ser aceito agora porque a organização está bloqueada. Fale com quem convidou você.',
    );
    expect(accountErrorText(pt, 'company_archived')).toBe(
      'Este convite não pode ser aceito agora porque o workspace foi arquivado. Fale com quem convidou você.',
    );
    expect(accountErrorText(pt, 'last_admin')).toBe(
      'Este workspace precisa de pelo menos um admin. Peça ao master da organização para tornar outra pessoa admin primeiro.',
    );
    expect(accountErrorText(pt, 'too_many_attempts')).toBe(
      'Muitas tentativas. Tente de novo em alguns minutos.',
    );
  });
});

describe('the companies a person can still join (45-default-org criterion 11)', () => {
  it('lists only the active companies a person is not in', () => {
    const active = [{ id: 'a' }, { id: 'b' }];
    expect(companiesToAdd(active, { companies: [{ id: 'a' }] })).toEqual([{ id: 'b' }]);
    expect(companiesToAdd(active, { companies: [{ id: 'a' }, { id: 'b' }] })).toEqual([]);
    expect(companiesToAdd(active, { companies: [] })).toEqual(active);
  });
});

describe('90-account-list', () => {
  const account: AccountDetails = {
    id: '1',
    name: 'Ana',
    email: 'ana@x.com',
    isSuperAdmin: false,
    createdAt: '2026-12-01T15:00:00Z',
    agencies: [],
    stats: { lastSignInAt: null, sessions: 0, openConversations: 2, messagesSent: 1234 },
  };

  it('says every permission in words (criterion 1)', () => {
    expect(
      (['super', 'master', 'admin', 'agent', null] as const).map((p) => permissionText(pt, p)),
    ).toEqual([
      'Super-admin',
      'Master da organização',
      'Admin do workspace',
      'Atendente',
      'Sem acesso',
    ]);
  });

  it('a master has one line, others one for each company (criterion 4)', () => {
    const agency = { id: 'a', name: 'Alfa', status: 'active' as const };
    expect(
      agencyAccess(pt, { ...agency, masterOf: 3, companies: [] }).map((l) => [l.name, l.detail]),
    ).toEqual([['Master da organização', '3 workspaces']]);
    expect(
      agencyAccess(pt, {
        ...agency,
        masterOf: null,
        companies: [
          { id: 'x', name: 'X', status: 'active', role: 'admin' },
          { id: 'y', name: 'Y', status: 'archived', role: 'agent' },
        ],
      }),
    ).toEqual([
      { id: 'x', name: 'X', detail: 'Admin do workspace', archived: false },
      { id: 'y', name: 'Y', detail: 'Atendente', archived: true },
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
