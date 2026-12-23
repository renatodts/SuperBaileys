import { describe, expect, it } from 'vitest';
import { activeAgencyName, navItems, placeName } from '../lib/nav';
import { pt } from './tr';

const agent = {
  activeAgencyId: 'a1',
  companies: [{ id: 'c1', name: 'Loja', role: 'agent' as const }],
  isMaster: false,
  isSuperAdmin: false,
  canManageTeam: false,
};
const labels = (me: Parameters<typeof navItems>[1]) => navItems(pt, me).map((i) => i.label);

describe('navItems (37-mobile-drawer criterion 15)', () => {
  it('gives an agent the four working pages', () => {
    expect(labels(agent)).toEqual(['Conversas', 'Contatos', 'Vendas', 'Números do WhatsApp']);
  });
  it('adds Bots and one Settings for a team manager (82-settings-page criterion 1)', () => {
    const manager = [
      'Conversas',
      'Contatos',
      'Vendas',
      'Números do WhatsApp',
      'Bots',
      'Configurações',
    ];
    expect(labels({ ...agent, canManageTeam: true })).toEqual(manager);
    expect(labels({ ...agent, canManageTeam: true, isSuperAdmin: true })).toEqual(manager);
    expect(navItems(pt, { ...agent, canManageTeam: true }).map((i) => i.href)).toEqual([
      '/',
      '/contacts',
      '/sales',
      '/numbers',
      '/bots',
      '/settings',
    ]);
  });
  it('gives a super-admin with no membership only Settings', () => {
    expect(
      labels({
        activeAgencyId: null,
        companies: [],
        isMaster: false,
        isSuperAdmin: true,
        canManageTeam: false,
      }),
    ).toEqual(['Configurações']);
  });
  it('gives a user with no active agency nothing (no menu button, criterion 7)', () => {
    expect(labels({ ...agent, activeAgencyId: null })).toEqual([]);
  });
  it('lets a master with no company work and manage', () => {
    expect(labels({ ...agent, companies: [], isMaster: true, canManageTeam: true })).toHaveLength(
      6,
    );
  });
});

describe('activeAgencyName (criterion 21)', () => {
  it('names the active agency', () => {
    const agencies = [
      { id: 'a1', name: 'Agência Sul', isMaster: true },
      { id: 'a2', name: 'Agência Norte', isMaster: true },
    ];
    expect(activeAgencyName({ agencies, activeAgencyId: 'a2' })).toBe('Agência Norte');
    expect(activeAgencyName({ agencies, activeAgencyId: null })).toBeNull();
  });
});

describe('placeName (80-company-brand criterion 14)', () => {
  it('names the company only on a domain with its brand', () => {
    const me = {
      agencies: [{ id: 'a', name: 'Agência', isMaster: false }],
      activeAgencyId: 'a',
      companies: [{ id: 'c', name: 'Loja', role: 'agent' as const }],
    };
    expect(placeName(me, { pinned: true, companyId: 'c' })).toBe('Loja');
    expect(placeName(me, { pinned: true, companyId: null })).toBe('Agência');
    expect(placeName(me, { pinned: false, companyId: 'c' })).toBe('Agência');
  });
});
