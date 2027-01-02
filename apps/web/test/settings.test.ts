import { describe, expect, it } from 'vitest';
import {
  agencyAddress,
  defaultBrandAddress,
  hasSettings,
  invitationsOf,
  isSection,
  type Member,
  peopleOf,
  salesSettingsAddress,
  settingsHome,
  settingsSections,
  sharedConnectionsAddress,
  standing,
  startsGroup,
  tabOf,
  tabsOf,
  teamAddress,
} from '../lib/settings';
import { pt } from './tr';

const attendant = { isSuperAdmin: false, canManageTeam: false };
const admin = { ...attendant, canManageTeam: true };
const superAdmin = { ...attendant, isSuperAdmin: true };
const ids = (me: Parameters<typeof settingsSections>[1]) =>
  settingsSections(pt, me).map((s) => s.id);

describe('the categories of Settings (82-settings-page criterion 2)', () => {
  it('follow what the person can manage', () => {
    expect(ids(attendant)).toEqual(['profile']);
    const workspace = [
      'profile',
      'workspace',
      'people',
      'service',
      'sales',
      'ai',
      'brand',
      'privacy',
    ];
    expect(ids(admin)).toEqual(workspace);
    // the default brand is set in the same place as a workspace's (123-settings-order criterion 4)
    expect(ids(superAdmin)).toEqual(['profile', 'ai', 'brand', 'platform']);
    expect(ids({ ...superAdmin, mode: 'personal' })).toEqual(['profile', 'ai', 'platform']);
    expect(ids({ ...admin, isSuperAdmin: true })).toEqual([...workspace, 'platform']);
  });
  it('are parted by a line after the workspace and before the platform (123 criterion 1)', () => {
    const lines = (me: Parameters<typeof settingsSections>[1]) => {
      const list = settingsSections(pt, me);
      return list.filter((_, i) => startsGroup(list, i)).map((s) => s.id);
    };
    expect(lines(attendant)).toEqual([]);
    expect(lines(admin)).toEqual(['people']);
    expect(lines({ ...admin, isSuperAdmin: true })).toEqual(['people', 'platform']);
    expect(lines(superAdmin)).toEqual(['ai', 'platform']);
  });
  it('have on a workspace’s domain only the way to the platform (123 criterion 8)', () => {
    const there = { ...attendant, platform: { address: null } };
    expect(ids(there)).toEqual(['profile', 'platform']);
    expect(hasSettings(there)).toBe(true);
    expect(settingsSections(pt, there)[1]?.tabs.map((t) => t.id)).toEqual(['elsewhere']);
  });
  it('have the default brand once, with no domain (123 criteria 4, 5)', () => {
    const both = { ...admin, isSuperAdmin: true };
    const list = settingsSections(pt, both);
    const brand = list.find((s) => s.id === 'brand');
    if (!brand) throw new Error('no brand');
    expect(tabsOf(brand, 'default').map((t) => t.id)).toEqual(['brand']);
    expect(tabsOf(brand, 'c1').map((t) => t.id)).toEqual(['brand', 'domain']);
    expect(list.at(-1)?.tabs.map((t) => t.id)).not.toContain('brand');
    expect(defaultBrandAddress(superAdmin)).toBe('/settings/brand?tab=brand&workspace=default');
    expect(defaultBrandAddress({ ...both, mode: 'personal' })).toBe('/settings/brand?tab=brand');
    expect(defaultBrandAddress({ ...superAdmin, mode: 'personal' })).toBe('/settings/platform');
  });
  it('have the AI connections of the workspace and of the platform in one place (131 criterion 11)', () => {
    const ai = (me: Parameters<typeof settingsSections>[1]) => {
      const s = settingsSections(pt, me).find((x) => x.id === 'ai');
      if (!s) throw new Error('no ai');
      return s;
    };
    const tabs = (s: ReturnType<typeof ai>, place: string) => tabsOf(s, place).map((t) => t.id);
    const both = { ...admin, isSuperAdmin: true };
    expect(ai(admin).workspace).toBe(true);
    expect(tabs(ai(admin), 'c1')).toEqual(['connections', 'transcription', 'knowledge-search']);
    expect(ai(both).workspace).toBe('default');
    expect(tabs(ai(both), 'c1')).toEqual(['connections', 'transcription', 'knowledge-search']);
    expect(tabs(ai(both), 'default')).toEqual(['connections']);
    // in Personal there is nothing to pick, and who manages no workspace transcribes nothing
    expect(ai({ ...both, mode: 'personal' }).workspace).toBe(true);
    expect(tabs(ai({ ...superAdmin, mode: 'personal' }), '')).toEqual(['connections']);
    expect(sharedConnectionsAddress(both)).toBe('/settings/ai?tab=connections&workspace=default');
    expect(sharedConnectionsAddress({ ...both, mode: 'personal' })).toBe(
      '/settings/ai?tab=connections',
    );
  });
  it('are in the main navigation only for who manages something', () => {
    expect([attendant, admin, superAdmin].map(hasSettings)).toEqual([false, true, true]);
  });
  it('open on the first one the person manages (criterion 3)', () => {
    expect(settingsHome(attendant)).toBe('/settings/profile');
    expect(settingsHome(admin)).toBe('/settings/people');
    expect(settingsHome(superAdmin)).toBe('/settings/platform');
  });
  it('know their own addresses and tabs', () => {
    expect(isSection('people')).toBe(true);
    expect(isSection('toString')).toBe(false);
    const people = settingsSections(pt, admin)[2];
    if (!people) throw new Error('no people');
    expect(tabOf(people, 'invitations')).toBe('invitations');
    expect(tabOf(people, 'nope')).toBe('team');
    // the name before 124-departments
    const service = settingsSections(pt, admin).find((x) => x.id === 'service');
    if (!service) throw new Error('no service');
    expect(tabOf(service, 'queues')).toBe('departments');
    expect(tabOf(people, undefined)).toBe('team');
    // three tabs before 136-installation-tab
    const platform = settingsSections(pt, superAdmin).find((x) => x.id === 'platform');
    if (!platform) throw new Error('no platform');
    for (const old of ['mode', 'currency', 'powered-by'])
      expect(tabOf(platform, old)).toBe('installation');
  });
});

describe('the old addresses (criterion 4)', () => {
  it.each([
    [{}, '/settings/people?tab=team'],
    [{ tab: 'people' }, '/settings/people?tab=team'],
    [{ tab: 'invitations' }, '/settings/people?tab=invitations'],
    [{ tab: 'departments' }, '/settings/service?tab=departments'],
    [{ tab: 'queues' }, '/settings/service?tab=departments'],
    [{ tab: 'quick-replies', workspace: 'c1' }, '/settings/service?tab=quick-replies&workspace=c1'],
    [{ tab: 'brand', workspace: 'c1' }, '/settings/brand?tab=brand&workspace=c1'],
    [{ tab: 'companies' }, '/settings/workspace?tab=details'],
    [{ tab: 'audit' }, '/settings/workspace?tab=audit'],
    [{ tab: 'constructor' }, '/settings/people?tab=team'],
    [{ tab: ['departments', 'x'] }, '/settings/service?tab=departments'],
  ])('%j goes to %s', (query, address) => {
    expect(teamAddress(query)).toBe(address);
  });
  it('of the Organization category go to where its things are now (118-workspaces-only)', () => {
    expect(agencyAddress(superAdmin, 'details')).toBe('/settings/platform?tab=workspaces');
    expect(agencyAddress(admin, 'workspaces')).toBe('/settings/workspace');
    expect(agencyAddress({ ...admin, isSuperAdmin: true }, 'audit')).toBe(
      '/settings/workspace?tab=audit',
    );
  });
  it('cannot be led out of the page by the workspace', () => {
    expect(teamAddress({ workspace: '//x.test/&tab=1' })).toBe(
      '/settings/people?tab=team&workspace=%2F%2Fx.test%2F%26tab%3D1',
    );
  });
});

const person = (id: string, roles: Record<string, 'admin' | 'agent'>): Member => ({
  id,
  name: id,
  email: null,
  workspaces: Object.entries(roles).map(([c, role]) => ({ id: c, name: c, role })),
});
const ana = person('ana', { c1: 'admin', c2: 'agent' });
const bia = person('bia', { c1: 'agent' });
const caio = person('caio', { c2: 'agent' });

describe('the people of a workspace (criterion 8)', () => {
  it('are its own, and everybody with no workspace', () => {
    const all = [ana, bia, caio];
    expect(peopleOf(all, 'c1')).toEqual([ana, bia]);
    expect(peopleOf(all, null)).toEqual(all);
  });
  it('show one role, or in how many workspaces they work', () => {
    expect(standing(ana, 'c1')).toBe('admin');
    expect(standing(ana, 'c2')).toBe('agent');
    expect(standing(ana, null)).toBe(2);
    expect(standing(bia, null)).toBe('agent');
  });
});

describe('the invitations of a list (criterion 10)', () => {
  it('are a workspace’s, or every workspace’s', () => {
    const list = [
      { id: 2, workspace: { id: 'c1' } },
      { id: 3, workspace: { id: 'c2' } },
    ];
    expect(invitationsOf(list, 'c1').map((i) => i.id)).toEqual([2]);
    expect(invitationsOf(list, null).map((i) => i.id)).toEqual([2, 3]);
  });
});

describe('the old addresses of the settings of Sales (92-sales-tabs criterion 13)', () => {
  const works = (role: 'admin' | 'agent') => ({ workspaces: [{ id: 'k', role }] }) as never;
  it('lead to the tab, on the same workspace', () => {
    expect(salesSettingsAddress(works('admin'), 'store', { workspaceId: 'k' })).toBe(
      '/settings/sales?tab=store&workspace=k',
    );
    expect(salesSettingsAddress(works('admin'), 'fields', {})).toBe('/settings/sales?tab=fields');
    expect(salesSettingsAddress(works('admin'), 'store', { workspaceId: '//x&tab=1' })).toBe(
      '/settings/sales?tab=store&workspace=%2F%2Fx%26tab%3D1',
    );
  });
  it('lead to Sales who manages no workspace', () => {
    expect(salesSettingsAddress(works('agent'), 'store', { workspaceId: 'k' })).toBe('/sales');
    expect(salesSettingsAddress({ workspaces: [] }, 'store', {})).toBe('/sales');
  });
});
