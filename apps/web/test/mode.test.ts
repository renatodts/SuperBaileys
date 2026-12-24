import { describe, expect, it } from 'vitest';
import {
  MODES,
  type ModeState,
  modeBlocked,
  modeHelp,
  severalWorkspaces,
  WORKSPACES_HREF,
} from '../lib/mode';
import { settingsSections } from '../lib/settings';
import { pt } from './tr';

// 91-operation-mode, 118-workspaces-only: what each mode shows.

const admin = {
  isSuperAdmin: true,
  canManageTeam: true,
  workspaces: [{ id: 'c', name: 'Loja', role: 'admin' as const }],
};
const platform = (me: Parameters<typeof settingsSections>[1]) =>
  settingsSections(pt, me)
    .find((s) => s.id === 'platform')
    ?.tabs.map((t) => t.id);

describe('the Platform category', () => {
  it('has the workspaces and the default brand where there are several (criterion 9)', () => {
    const all = ['accounts', 'workspaces', 'brand', 'connections', 'ai', 'audit', 'mode'];
    expect(platform({ ...admin, mode: 'workspaces' })).toEqual(all);
    expect(platform(admin)).toEqual(all);
  });
  it('has neither in Personal, until its one workspace is archived (criterion 10)', () => {
    expect(platform({ ...admin, mode: 'personal' })).toEqual([
      'accounts',
      'connections',
      'ai',
      'audit',
      'mode',
    ]);
    expect(platform({ ...admin, workspaces: [], mode: 'personal' })).toContain('workspaces');
  });
});

describe('the modes', () => {
  it('say whether there are several workspaces', () => {
    expect(MODES.map((mode) => severalWorkspaces({ mode }))).toEqual([false, true]);
    expect(severalWorkspaces({})).toBe(true);
  });
  it('that do not fit say how many there are (criteria 4, 5, 8)', () => {
    const now = (mode: ModeState['mode'], workspaces: number) =>
      MODES.map((m) => modeBlocked(pt, m, { mode, workspaces }));
    expect(now('workspaces', 1)).toEqual([null, null]);
    expect(now('workspaces', 3)).toEqual(['Precisa de um só workspace ativo. Hoje são 3.', null]);
    expect(now('workspaces', 0)).toEqual([
      'Precisa de um workspace ativo. Hoje não há nenhum.',
      null,
    ]);
    expect(now('personal', 0)).toEqual([null, null]);
  });
  it('that are blocked say how to free them, and where (criterion 14)', () => {
    expect(modeHelp(pt, 'personal', { mode: 'workspaces', workspaces: 1 })).toBeNull();
    expect(modeHelp(pt, 'personal', { mode: 'workspaces', workspaces: 3 })).toEqual({
      title: 'Ainda não dá para mudar para Pessoal',
      why: 'Este modo funciona com só um workspace. Há 3 workspaces ativos.',
      how: 'Arquive os workspaces que você não usa, até sobrar só um. As pessoas dos workspaces arquivados perdem o acesso, mas nada é apagado.',
      link: { href: WORKSPACES_HREF, label: 'Ver workspaces' },
    });
  });
});
