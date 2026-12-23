import { describe, expect, it } from 'vitest';
import { accountErrorText, auditSentence } from '../lib/accounts';
import { brandOrDefault, canWork, DEFAULT_BRAND, domainLink, weakColor } from '../lib/brand';
import { hostHeader } from '../lib/server';
import { pt } from './tr';

describe('brand helpers (06-white-label)', () => {
  it('falls back to the default for anything malformed (criterion 21)', () => {
    expect(brandOrDefault(null)).toEqual(DEFAULT_BRAND);
    expect(
      brandOrDefault({
        appName: 'Sol',
        color: 'red',
        logoUrl: 'javascript:alert(1)',
        pinned: 'yes',
      }),
    ).toEqual({ ...DEFAULT_BRAND, appName: 'Sol' });
    const ok = {
      agencyId: 'a',
      companyId: 'c',
      appName: 'Sol',
      color: '#0b5cad',
      logoUrl: '/api/branding/logo/a?v=1',
      pinned: true,
    };
    expect(brandOrDefault(ok)).toEqual(ok);
  });

  it('derives the weak colour by mixing into white (criterion 5)', () => {
    expect(weakColor('#000000')).toBe('#e0e0e0');
    expect(weakColor('#ffffff')).toBe('#ffffff');
    expect(weakColor('#12805c')).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('builds the same link on the agency domain, or none (criteria 20, 24)', () => {
    expect(domainLink('painel.sol.com.br', 'https://app.example.com/invite/abc')).toBe(
      'https://painel.sol.com.br/invite/abc',
    );
    expect(domainLink(null, 'https://app.example.com/invite/abc')).toBeNull();
    expect(domainLink('painel.sol.com.br', 'https://painel.sol.com.br/invite/abc')).toBeNull();
  });

  it('shows Conversations and Numbers only to someone who can work (criterion 26)', () => {
    expect(canWork({ activeAgencyId: null, companies: [], isMaster: false })).toBe(false);
    expect(canWork({ activeAgencyId: 'a', companies: [], isMaster: false })).toBe(false);
    expect(canWork({ activeAgencyId: 'a', companies: [], isMaster: true })).toBe(true);
    expect(
      canWork({
        activeAgencyId: 'a',
        companies: [{ id: 'c', name: 'C', role: 'agent' }],
        isMaster: false,
      }),
    ).toBe(true);
  });

  it('reads the host header without port', () => {
    expect(hostHeader(new Headers({ host: 'Painel.Sol.com:3000' }))).toBe('painel.sol.com');
    expect(hostHeader(new Headers())).toBeNull();
  });

  it('has wording for the new error codes and audit rows (criteria 4, 10, 16)', () => {
    expect(accountErrorText(pt, 'domain_taken')).toBe(
      'Este domínio já está em uso ou em cadastro por uma organização ou workspace. Remova-o de lá primeiro ou fale com o administrador da instância.',
    );
    expect(accountErrorText(pt, 'domain_in_use')).toBe('Você está usando este domínio agora.');
    expect(accountErrorText(pt, 'invalid_domain')).toBe('Domínio inválido.');
    expect(accountErrorText(pt, 'low_contrast')).toBe(
      'Essa cor deixa o texto dos botões ilegível. Escolha uma cor mais escura.',
    );
    expect(accountErrorText(pt, 'unsupported_image')).toBe('Use PNG, JPEG ou WebP de até 512 KB.');
    const row = {
      id: '1',
      at: '',
      agency: null,
      actorName: 'Ana',
      targetType: 'agency',
      targetId: null,
    };
    expect(
      auditSentence(pt, { ...row, action: 'agency.domain_set', detail: { to: 'x.com' } }),
    ).toBe('Ana definiu o domínio próprio x.com');
    expect(auditSentence(pt, { ...row, action: 'agency.branding_updated', detail: {} })).toBe(
      'Ana alterou a marca da organização',
    );
    // 80-company-brand: the company by name
    const company = (action: string, detail: Record<string, unknown>) =>
      auditSentence(pt, { ...row, action, detail: { company: 'Loja', ...detail } });
    expect(company('company.branding_updated', {})).toBe('Ana alterou a marca do workspace Loja');
    expect(company('company.domain_set', { to: 'x.com' })).toBe(
      'Ana definiu o domínio próprio do workspace Loja: x.com',
    );
    expect(company('company.domain_set', { to: null })).toBe(
      'Ana removeu o domínio próprio do workspace Loja',
    );
  });
});
