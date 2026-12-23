import { describe, expect, it } from 'vitest';
import {
  agencyOf,
  canEdit,
  hasSettings,
  invitationsOf,
  isSection,
  linkCompany,
  type Member,
  offersAll,
  peopleOf,
  salesSettingsAddress,
  settingsHome,
  settingsSections,
  standing,
  tabOf,
  teamAddress,
} from '../lib/settings';
import { pt } from './tr';

const attendant = { isMaster: false, isSuperAdmin: false, canManageTeam: false };
const admin = { ...attendant, canManageTeam: true };
const master = { ...admin, isMaster: true };
const ids = (me: typeof attendant) => settingsSections(pt, me).map((s) => s.id);

describe('the categories of Settings (82-settings-page criterion 2)', () => {
  it('follow what the person can manage', () => {
    expect(ids(attendant)).toEqual(['profile']);
    const company = ['profile', 'people', 'service', 'sales', 'brand', 'privacy'];
    expect(ids(admin)).toEqual(company);
    expect(ids(master)).toEqual([...company, 'agency']);
    expect(ids({ ...attendant, isSuperAdmin: true })).toEqual(['profile', 'agency', 'platform']);
    expect(ids({ ...master, isSuperAdmin: true })).toHaveLength(8);
  });
  it('are in the main navigation only for who manages something', () => {
    expect([attendant, admin, { ...attendant, isSuperAdmin: true }].map(hasSettings)).toEqual([
      false,
      true,
      true,
    ]);
  });
  it('open on the first one the person manages (criterion 3)', () => {
    expect(settingsHome(attendant)).toBe('/settings/profile');
    expect(settingsHome(master)).toBe('/settings/people');
    expect(settingsHome({ ...attendant, isSuperAdmin: true })).toBe('/settings/agency');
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

describe('the Agency category (criteria 19 to 21)', () => {
  const tabs = (me: typeof attendant) =>
    settingsSections(pt, me)
      .find((s) => s.id === 'agency')
      ?.tabs.map((t) => t.id);
  it('has the details for the super-admin and the rest for a master', () => {
    expect(tabs(master)).toEqual(['companies', 'masters', 'audit']);
    expect(tabs({ ...attendant, isSuperAdmin: true })).toEqual(['details']);
    expect(tabs({ ...master, isSuperAdmin: true })).toEqual([
      'details',
      'companies',
      'masters',
      'audit',
    ]);
  });
  it('shows the chosen agency while it exists, else the active, else the first', () => {
    const list = [{ id: 'a1' }, { id: 'a2' }, { id: 'a3' }];
    expect(agencyOf('a2', list, null)).toBe('a2');
    expect(agencyOf('a2', list, 'a3')).toBe('a3');
    expect(agencyOf('a2', null, 'a3')).toBe('a3');
    expect(agencyOf('a2', list, 'gone')).toBe('a2');
    expect(agencyOf(null, list, null)).toBe('a1');
    expect(agencyOf(null, null, null)).toBeNull();
    expect(agencyOf(null, [], null)).toBeNull();
  });
});

describe('the old addresses (criterion 4)', () => {
  it.each([
    [{}, '/settings/people?tab=team'],
    [{ tab: 'people' }, '/settings/people?tab=team'],
    [{ tab: 'invitations' }, '/settings/people?tab=invitations'],
    [{ tab: 'queues' }, '/settings/service?tab=queues'],
    [{ tab: 'quick-replies', company: 'c1' }, '/settings/service?tab=quick-replies&company=c1'],
    [{ tab: 'brand', company: 'agency' }, '/settings/brand?tab=brand&company=agency'],
    [{ tab: 'companies' }, '/settings/agency?tab=companies'],
    [{ tab: 'audit' }, '/settings/agency?tab=audit'],
    [{ tab: 'constructor' }, '/settings/people?tab=team'],
    [{ tab: ['queues', 'x'] }, '/settings/service?tab=queues'],
  ])('%j goes to %s', (query, address) => {
    expect(teamAddress(query)).toBe(address);
  });
  it('cannot be led out of the page by the company', () => {
    expect(teamAddress({ company: '//x.test/&tab=1' })).toBe(
      '/settings/people?tab=team&company=%2F%2Fx.test%2F%26tab%3D1',
    );
  });
});

const person = (
  id: string,
  roles: Record<string, 'admin' | 'agent'>,
  isMaster = false,
): Member => ({
  id,
  name: id,
  email: null,
  master: isMaster,
  companies: Object.entries(roles).map(([c, role]) => ({ id: c, name: c, role })),
});
const mara = person('mara', {}, true);
const ana = person('ana', { c1: 'admin', c2: 'agent' });
const bia = person('bia', { c1: 'agent' });
const caio = person('caio', { c2: 'agent' });
const lone = person('lone', {});

describe('the people of a company (criterion 8)', () => {
  it('are its own and the masters, and everybody with no company', () => {
    const all = [mara, ana, bia, caio, lone];
    expect(peopleOf(all, 'c1')).toEqual([mara, ana, bia]);
    expect(peopleOf(all, null)).toEqual(all);
  });
  it('show one role, or in how many companies they work', () => {
    expect(standing(mara, 'c1')).toBe('master');
    expect(standing(ana, 'c1')).toBe('admin');
    expect(standing(ana, 'c2')).toBe('agent');
    expect(standing(ana, null)).toBe(2);
    expect(standing(bia, null)).toBe('agent');
    expect(standing(lone, null)).toBe(0);
  });
  it('open for who can change them', () => {
    const as = (id: string, role: 'admin' | 'agent') => ({
      user: { id, name: id, email: '' },
      isMaster: false,
      companies: [{ id: 'c1', name: 'c1', role }],
    });
    expect(canEdit(as('ana', 'admin'), bia, 'c1')).toBe(true);
    expect(canEdit(as('ana', 'admin'), ana, 'c1')).toBe(true);
    expect(canEdit(as('zoe', 'admin'), ana, 'c1')).toBe(false);
    expect(canEdit(as('ana', 'admin'), mara, 'c1')).toBe(false);
    expect(canEdit(as('ana', 'admin'), caio, 'c2')).toBe(false);
    expect(canEdit(as('ana', 'admin'), bia, null)).toBe(false);
    expect(canEdit(as('bia', 'agent'), bia, 'c1')).toBe(false);
    expect(canEdit({ ...as('mara', 'admin'), isMaster: true }, ana, null)).toBe(true);
  });
  it('get a link on the domain of their only active company', () => {
    const companies = [
      { id: 'c1', status: 'active' as const },
      { id: 'c2', status: 'archived' as const },
    ];
    expect(linkCompany(bia, companies)).toBe('c1');
    expect(linkCompany(ana, companies)).toBe('c1');
    expect(linkCompany(caio, companies)).toBeNull();
    expect(linkCompany(mara, companies)).toBeNull();
    expect(
      linkCompany(
        ana,
        companies.map((c) => ({ ...c, status: 'active' as const })),
      ),
    ).toBeNull();
  });
  it('are offered all together only when there is more than one company', () => {
    expect(offersAll(1, 1)).toBe(false);
    expect(offersAll(1, 2)).toBe(true);
    expect(offersAll(2, 2)).toBe(true);
    expect(offersAll(0, 0)).toBe(true);
  });
});

describe('the invitations of a list (criteria 10, 12)', () => {
  it('are a company’s, every company’s, or the masters’', () => {
    const list = [
      { id: 1, role: 'master', company: null },
      { id: 2, role: 'agent', company: { id: 'c1' } },
      { id: 3, role: 'admin', company: { id: 'c2' } },
    ];
    const of = (x: Parameters<typeof invitationsOf>[1]) => invitationsOf(list, x).map((i) => i.id);
    expect(of('masters')).toEqual([1]);
    expect(of({ companyId: 'c1' })).toEqual([2]);
    expect(of({ companyId: null })).toEqual([2, 3]);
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
