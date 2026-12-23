import { describe, expect, it } from 'vitest';
import {
  agenciesShown,
  hasOwnPanel,
  MODES,
  type ModeState,
  modeBlocked,
  modeHelp,
  modeOf,
  modesOffered,
  setupNameLabel,
  severalAgencies,
  severalCompanies,
} from '../lib/mode';
import { placeName } from '../lib/nav';
import { listedCompany, settingsSections } from '../lib/settings';
import { pt } from './tr';

// 91-operation-mode: what each mode shows.

const master = {
  isMaster: true,
  isSuperAdmin: false,
  canManageTeam: true,
  companies: [{ id: 'c', name: 'Loja', role: 'admin' as const }],
};
const both = { ...master, isSuperAdmin: true };
const admin = { ...both, isMaster: false, canManageTeam: false, companies: [] };
const agency = (me: Parameters<typeof settingsSections>[1]) => {
  const s = settingsSections(pt, me).find((x) => x.id === 'agency');
  return [s?.label, ...(s?.tabs ?? []).map((t) => t.label)];
};

describe('the Agency category', () => {
  it('stays as it was with agencies, and with an api that says no mode (criterion 13)', () => {
    for (const mode of ['agencies', undefined] as const) {
      expect(agency({ ...both, mode })).toEqual([
        'Organização',
        'Dados',
        'Workspaces',
        'Masters',
        'Auditoria',
      ]);
      expect(agency({ ...admin, mode })).toEqual(['Organização', 'Dados']);
    }
  });
  it('is about companies in business (criterion 9)', () => {
    expect(agency({ ...both, mode: 'business' })).toEqual([
      'Workspaces',
      'Workspaces',
      'Masters',
      'Auditoria',
      'Dados',
    ]);
    expect(agency({ ...master, mode: 'business' })).toEqual([
      'Workspaces',
      'Workspaces',
      'Masters',
      'Auditoria',
    ]);
    expect(agency({ ...admin, mode: 'business' })).toEqual(['Workspaces', 'Dados']);
  });
  it('is about the one company in individual (criterion 10)', () => {
    for (const me of [both, master])
      expect(agency({ ...me, mode: 'individual' })).toEqual([
        'Workspace',
        'Dados',
        'Masters',
        'Auditoria',
      ]);
    expect(agency({ ...admin, mode: 'individual' })).toEqual(['Workspace', 'Dados']);
    // the one company archived: the list is where it comes back
    expect(agency({ ...master, companies: [], mode: 'individual' })).toEqual([
      'Workspace',
      'Workspaces',
      'Masters',
      'Auditoria',
    ]);
  });
  it('is in the last tab of Platform, General (criterion 8, 103-platform-currency 4)', () => {
    const platform = settingsSections(pt, both).find((s) => s.id === 'platform');
    expect(platform?.tabs.at(-1)).toEqual({ id: 'mode', label: 'Geral' });
  });
});

describe('the modes', () => {
  it('say what they have several of', () => {
    expect(MODES.map((mode) => [severalAgencies({ mode }), severalCompanies({ mode })])).toEqual([
      [false, false],
      [false, true],
      [true, true],
    ]);
    expect(modeOf({})).toBe('agencies');
  });
  it('are two, and a third only where it is in use', () => {
    expect(modesOffered(false)).toEqual(['individual', 'business']);
    expect(modesOffered(true)).toEqual(MODES);
  });
  it('that do not fit say how many there are (criteria 4, 5, 8)', () => {
    const now = (mode: ModeState['mode'], agencies: number, companies: number) =>
      MODES.map((m) => modeBlocked(pt, m, { mode, agencies, companies }));
    expect(now('agencies', 1, 1)).toEqual([null, null, null]);
    expect(now('agencies', 1, 3)).toEqual([
      'Precisa de um só workspace ativo. Hoje são 3.',
      null,
      null,
    ]);
    expect(now('agencies', 2, 2)).toEqual([
      'Precisa de uma só organização ativa. Hoje são 2.',
      'Precisa de uma só organização ativa. Hoje são 2.',
      null,
    ]);
    expect(now('agencies', 0, 0)).toEqual([
      'Precisa de uma organização ativa. Hoje não há nenhuma.',
      'Precisa de uma organização ativa. Hoje não há nenhuma.',
      null,
    ]);
    expect(now('individual', 1, 0)).toEqual([null, null, null]);
  });
  it('that are blocked say how to free them, and where (criterion 14)', () => {
    const help = (mode: ModeState['mode'], agencies: number, companies: number, isMaster = true) =>
      modeHelp(pt, { isMaster }, mode, { mode: 'agencies', agencies, companies });
    expect(help('business', 1, 3)).toBeNull();
    expect(help('business', 2, 3)).toEqual({
      title: 'Ainda não dá para mudar para Workspaces',
      why: 'Este modo funciona com só uma organização. Há 2 organizações ativas.',
      how: 'Bloqueie as organizações que você não usa, até sobrar só uma. As pessoas das organizações bloqueadas perdem o acesso, mas nada é apagado.',
      link: { href: '/settings/agency?tab=details', label: 'Ver organizações' },
    });
    expect(help('individual', 1, 3)?.link?.href).toBe('/settings/agency?tab=companies');
    // only a master has the list of companies
    expect(help('individual', 1, 3, false)).toMatchObject({
      how: 'Peça a um master da organização para deixar só um workspace ativo. Nada é apagado.',
      link: null,
    });
  });
  it('ask for the name of what the person has (criterion 7)', () => {
    expect([null, ...MODES].map((m) => setupNameLabel(pt, m))).toEqual([
      'Nome do seu workspace',
      'Nome do seu workspace',
      'Nome do seu workspace',
      'Nome da organização',
    ]);
  });
});

it('a master of one company sees the people of the archived ones too (criterion 10)', () => {
  expect(listedCompany({ mode: 'individual', isMaster: true }, 'c')).toBeNull();
  expect(listedCompany({ mode: 'individual', isMaster: false }, 'c')).toBe('c');
  expect(listedCompany({ mode: 'business', isMaster: true }, 'c')).toBe('c');
});

it('a blocked agency shows only while it is the only kind there is', () => {
  const on = { id: 'a', status: 'active' };
  const off = { id: 'b', status: 'blocked' };
  expect(agenciesShown({ mode: 'agencies' }, [off, on])).toEqual([off, on]);
  expect(agenciesShown({ mode: 'business' }, [off, on])).toEqual([on]);
  expect(agenciesShown({ mode: 'individual' }, [off])).toEqual([off]);
});

it('a company has a panel of its own with any part of it, an unfinished domain too (criterion 11)', () => {
  const branding = { appName: null, color: null, logoUrl: null, domain: null };
  const domain = { claim: null, live: null };
  expect(hasOwnPanel({ branding, domain })).toBe(false);
  expect(hasOwnPanel({ branding: { ...branding, color: '#112233' }, domain })).toBe(true);
  expect(hasOwnPanel({ branding: { ...branding, domain: 'x.com' }, domain })).toBe(true);
  expect(hasOwnPanel({ branding, domain: { ...domain, claim: {} } })).toBe(true);
});

it('the phone menu names the only company outside of agencies (criterion 12)', () => {
  const me = {
    agencies: [{ id: 'a', name: 'Grupo', isMaster: true }],
    activeAgencyId: 'a',
    companies: master.companies,
  };
  const brand = { pinned: false, companyId: null };
  expect(placeName({ ...me, mode: 'agencies' }, brand)).toBe('Grupo');
  expect(placeName({ ...me, mode: 'business' }, brand)).toBe('Loja');
  expect(
    placeName({ ...me, companies: [...me.companies, ...me.companies], mode: 'business' }, brand),
  ).toBe('Grupo');
});
