import { describe, expect, it } from 'vitest';
import { activeAgencyName, navItems } from '../lib/nav';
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
    expect(labels(agent)).toEqual(['Conversas', 'Contatos', 'Vendas', 'Números']);
  });
  it('adds Bots and Team for a team manager', () => {
    expect(labels({ ...agent, canManageTeam: true })).toEqual([
      'Conversas',
      'Contatos',
      'Vendas',
      'Números',
      'Bots',
      'Equipe',
    ]);
  });
  it('gives a super-admin team manager all seven, in the order of the old bar', () => {
    expect(labels({ ...agent, canManageTeam: true, isSuperAdmin: true })).toEqual([
      'Conversas',
      'Contatos',
      'Vendas',
      'Números',
      'Bots',
      'Equipe',
      'Admin',
    ]);
    expect(
      navItems(pt, { ...agent, canManageTeam: true, isSuperAdmin: true }).map((i) => i.href),
    ).toEqual(['/', '/contacts', '/sales', '/numbers', '/bots', '/team', '/admin']);
  });
  it('gives a super-admin with no membership only Admin', () => {
    expect(
      labels({
        activeAgencyId: null,
        companies: [],
        isMaster: false,
        isSuperAdmin: true,
        canManageTeam: false,
      }),
    ).toEqual(['Admin']);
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
      { id: 'a1', name: 'Agência Sul' },
      { id: 'a2', name: 'Agência Norte' },
    ];
    expect(activeAgencyName({ agencies, activeAgencyId: 'a2' })).toBe('Agência Norte');
    expect(activeAgencyName({ agencies, activeAgencyId: null })).toBeNull();
  });
});
