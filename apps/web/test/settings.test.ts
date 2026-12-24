import { describe, expect, it } from 'vitest';
import {
  agencyAddress,
  hasSettings,
  invitationsOf,
  isSection,
  type Member,
  peopleOf,
  salesSettingsAddress,
  settingsHome,
  settingsSections,
  standing,
  tabOf,
  teamAddress,
} from '../lib/settings';
import { pt } from './tr';

const attendant = { isSuperAdmin: false, canManageTeam: false };
const admin = { ...attendant, canManageTeam: true };
const superAdmin = { ...attendant, isSuperAdmin: true };
const ids = (me: typeof attendant) => settingsSections(pt, me).map((s) => s.id);

describe('the categories of Settings (82-settings-page criterion 2)', () => {
  it('follow what the person can manage', () => {
    expect(ids(attendant)).toEqual(['profile']);
    const company = ['profile', 'people', 'service', 'sales', 'brand', 'privacy', 'workspace'];
    expect(ids(admin)).toEqual(company);
    expect(ids(superAdmin)).toEqual(['profile', 'platform']);
    expect(ids({ ...admin, isSuperAdmin: true })).toEqual([...company, 'platform']);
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
    const people = settingsSections(pt, admin)[1];
    if (!people) throw new Error('no people');
    expect(tabOf(people, 'invitations')).toBe('invitations');
    expect(tabOf(people, 'nope')).toBe('team');
    expect(tabOf(people, undefined)).toBe('team');
  });
});

describe('the old addresses (criterion 4)', () => {
  it.each([
    [{}, '/settings/people?tab=team'],
    [{ tab: 'people' }, '/settings/people?tab=team'],
    [{ tab: 'invitations' }, '/settings/people?tab=invitations'],
    [{ tab: 'queues' }, '/settings/service?tab=queues'],
    [{ tab: 'quick-replies', company: 'c1' }, '/settings/service?tab=quick-replies&company=c1'],
    [{ tab: 'brand', company: 'c1' }, '/settings/brand?tab=brand&company=c1'],
    [{ tab: 'companies' }, '/settings/workspace?tab=details'],
    [{ tab: 'audit' }, '/settings/workspace?tab=audit'],
    [{ tab: 'constructor' }, '/settings/people?tab=team'],
    [{ tab: ['queues', 'x'] }, '/settings/service?tab=queues'],
  ])('%j goes to %s', (query, address) => {
    expect(teamAddress(query)).toBe(address);
  });
  it('of the Organization category go to where its things are now (118-workspaces-only)', () => {
    expect(agencyAddress(superAdmin, 'details')).toBe('/settings/platform?tab=workspaces');
    expect(agencyAddress(admin, 'companies')).toBe('/settings/workspace');
    expect(agencyAddress({ ...admin, isSuperAdmin: true }, 'audit')).toBe(
      '/settings/workspace?tab=audit',
    );
  });
  it('cannot be led out of the page by the company', () => {
    expect(teamAddress({ company: '//x.test/&tab=1' })).toBe(
      '/settings/people?tab=team&company=%2F%2Fx.test%2F%26tab%3D1',
    );
  });
});

const person = (id: string, roles: Record<string, 'admin' | 'agent'>): Member => ({
  id,
  name: id,
  email: null,
  companies: Object.entries(roles).map(([c, role]) => ({ id: c, name: c, role })),
});
const ana = person('ana', { c1: 'admin', c2: 'agent' });
const bia = person('bia', { c1: 'agent' });
const caio = person('caio', { c2: 'agent' });

describe('the people of a company (criterion 8)', () => {
  it('are its own, and everybody with no company', () => {
    const all = [ana, bia, caio];
    expect(peopleOf(all, 'c1')).toEqual([ana, bia]);
    expect(peopleOf(all, null)).toEqual(all);
  });
  it('show one role, or in how many companies they work', () => {
    expect(standing(ana, 'c1')).toBe('admin');
    expect(standing(ana, 'c2')).toBe('agent');
    expect(standing(ana, null)).toBe(2);
    expect(standing(bia, null)).toBe('agent');
  });
});

describe('the invitations of a list (criterion 10)', () => {
  it('are a company’s, or every company’s', () => {
    const list = [
      { id: 2, company: { id: 'c1' } },
      { id: 3, company: { id: 'c2' } },
    ];
    expect(invitationsOf(list, 'c1').map((i) => i.id)).toEqual([2]);
    expect(invitationsOf(list, null).map((i) => i.id)).toEqual([2, 3]);
  });
});

describe('the old addresses of the settings of Sales (92-sales-tabs criterion 13)', () => {
  const works = (role: 'admin' | 'agent') => ({ companies: [{ id: 'k', role }] }) as never;
  it('lead to the tab, on the same company', () => {
    expect(salesSettingsAddress(works('admin'), 'store', { companyId: 'k' })).toBe(
      '/settings/sales?tab=store&company=k',
    );
    expect(salesSettingsAddress(works('admin'), 'fields', {})).toBe('/settings/sales?tab=fields');
    expect(salesSettingsAddress(works('admin'), 'store', { companyId: '//x&tab=1' })).toBe(
      '/settings/sales?tab=store&company=%2F%2Fx%26tab%3D1',
    );
  });
  it('lead to Sales who manages no company', () => {
    expect(salesSettingsAddress(works('agent'), 'store', { companyId: 'k' })).toBe('/sales');
    expect(salesSettingsAddress({ companies: [] }, 'store', {})).toBe('/sales');
  });
});
