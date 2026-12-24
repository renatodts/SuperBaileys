import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { accountErrorText } from '../lib/accounts';
import {
  type DomainView,
  domainNextStep,
  domainProblemText,
  looksLikeRoot,
  needsCheck,
} from '../lib/domains';
import { pt } from './tr';

describe('own domain texts (52-agency-domains S3)', () => {
  it('every problem of the api has its own line (criterion 16)', () => {
    const source = readFileSync(
      new URL('../../../packages/db/src/workspace-domains.ts', import.meta.url),
      'utf8',
    );
    const union = /export type DomainProblem =([^;]+);/.exec(source)?.[1] ?? '';
    const codes = [...union.matchAll(/'([a-z0-9_]+)'/g)].map((m) => String(m[1]));
    expect(codes).toHaveLength(11);
    const texts = codes.map((c) => domainProblemText(pt, c));
    expect(new Set([...texts, domainProblemText(pt, '?')]).size).toBe(12);
    expect(domainProblemText(pt, 'address_elsewhere', ['198.51.100.1'])).toContain(
      '(198.51.100.1)',
    );
  });
  it('warns on the address of the site, not on a subdomain (criterion 14)', () => {
    for (const d of ['agencia.com', 'Agencia.com.br ', 'agencia.adv.br', 'agencia.pro.br']) {
      expect(looksLikeRoot(d)).toBe(true);
    }
    for (const d of ['painel.agencia.com', 'painel.agencia.com.br', 'agencia', '']) {
      expect(looksLikeRoot(d)).toBe(false);
    }
  });
  it('checks while something is not settled (criterion 15)', () => {
    const live = { domain: 'a.b.c', status: 'active', problems: [], checkedAt: null } as const;
    const v = (o: Partial<DomainView>): DomainView => ({
      enabled: true,
      live: null,
      claim: null,
      ...o,
    });
    expect(needsCheck(null)).toBe(false);
    expect(needsCheck(v({}))).toBe(false);
    expect(needsCheck(v({ live: { ...live, problems: [] } }))).toBe(false);
    expect(needsCheck(v({ live: { ...live, status: 'error', problems: [] } }))).toBe(true);
    expect(domainNextStep(pt, 'pending')).toContain('volte aqui');
    expect(domainNextStep(pt, 'error')).toBeNull();
  });
  it('the limit says when to try again (criterion 8)', () => {
    const text = accountErrorText(pt, 'domain_limit', { retryAt: '2026-12-28T15:00:00Z' });
    expect(text).toMatch(/a partir de 28\/12 às \d{2}:\d{2}\.$/);
  });
});
