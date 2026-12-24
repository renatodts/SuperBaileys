import { describe, expect, it } from 'vitest';
import { navItems, placeName } from '../lib/nav';
import { pt } from './tr';

const agent = {
  workspaces: [{ id: 'c1', name: 'Loja', role: 'agent' as const }],
  isSuperAdmin: false,
  canManageTeam: false,
};
const labels = (me: Parameters<typeof navItems>[1]) => navItems(pt, me).map((i) => i.label);

describe('navItems (37-mobile-drawer criterion 15)', () => {
  it('gives an agent the four working pages', () => {
    expect(labels(agent)).toEqual(['Conversas', 'Contatos', 'Vendas', 'Dispositivos']);
  });
  it('adds Bots and one Settings for a team manager (82-settings-page criterion 1)', () => {
    const manager = ['Conversas', 'Contatos', 'Vendas', 'Dispositivos', 'Bots', 'Configurações'];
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
    expect(labels({ ...agent, workspaces: [], isSuperAdmin: true })).toEqual(['Configurações']);
  });
  it('gives a user with no workspace nothing (no menu button, criterion 7)', () => {
    expect(labels({ ...agent, workspaces: [] })).toEqual([]);
  });
});

describe('placeName (80-company-brand criterion 14)', () => {
  it('names the only workspace, or the one of the custom domain', () => {
    const one = { workspaces: [{ id: 'c', name: 'Loja', role: 'agent' as const }] };
    const two = {
      workspaces: [...one.workspaces, { id: 'd', name: 'Filial', role: 'agent' as const }],
    };
    const brand = { pinned: false, workspaceId: null };
    expect(placeName(one, brand)).toBe('Loja');
    expect(placeName(two, brand)).toBeNull();
    expect(placeName(two, { pinned: true, workspaceId: 'd' })).toBe('Filial');
  });
});
