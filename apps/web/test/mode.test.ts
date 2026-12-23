import { describe, expect, it } from 'vitest';
import {
  agenciesShown,
  hasOwnPanel,
  MODES,
  type ModeState,
  modeBlocked,
  modeOf,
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
        'Agência',
        'Dados',
        'Empresas',
        'Masters',
        'Auditoria',
      ]);
      expect(agency({ ...admin, mode })).toEqual(['Agência', 'Dados']);
    }
  });
  it('is about companies in business (criterion 9)', () => {
    expect(agency({ ...both, mode: 'business' })).toEqual([
      'Empresas',
      'Empresas',
      'Masters',
      'Auditoria',
      'Dados',
    ]);
    expect(agency({ ...master, mode: 'business' })).toEqual([
      'Empresas',
      'Empresas',
      'Masters',
      'Auditoria',
    ]);
    expect(agency({ ...admin, mode: 'business' })).toEqual(['Empresas', 'Dados']);
  });
  it('is about the one company in individual (criterion 10)', () => {
    for (const me of [both, master])
      expect(agency({ ...me, mode: 'individual' })).toEqual([
        'Empresa',
        'Dados',
        'Masters',
        'Auditoria',
      ]);
    expect(agency({ ...admin, mode: 'individual' })).toEqual(['Empresa', 'Dados']);
    // the one company archived: the list is where it comes back
    expect(agency({ ...master, companies: [], mode: 'individual' })).toEqual([
      'Empresa',
      'Empresas',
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
  it('that do not fit say how many there are (criteria 4, 5, 8)', () => {
    const now = (mode: ModeState['mode'], agencies: number, companies: number) =>
      MODES.map((m) => modeBlocked(pt, m, { mode, agencies, companies }));
    expect(now('agencies', 1, 1)).toEqual([null, null, null]);
    expect(now('agencies', 1, 3)).toEqual(['Há 3 empresas ativas.', null, null]);
    expect(now('agencies', 2, 2)).toEqual(['Há 2 agências ativas.', 'Há 2 agências ativas.', null]);
    expect(now('agencies', 0, 0)).toEqual(['Não há agência ativa.', 'Não há agência ativa.', null]);
    expect(now('individual', 1, 0)).toEqual([null, null, null]);
  });
  it('ask for the name of what the person has (criterion 7)', () => {
    expect([null, ...MODES].map((m) => setupNameLabel(pt, m))).toEqual([
      'Nome da sua empresa',
      'Nome do seu espaço',
      'Nome da sua empresa',
      'Nome da agência',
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
