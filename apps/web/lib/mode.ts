// The operation mode of the installation (91-operation-mode, AD-111, 118-workspaces-only): what the
// panel shows in each one. The api refuses on its own what a mode does not take.

import type { Translate } from './i18n';
import type { Me } from './types';

export type Mode = 'personal' | 'workspaces';
export const MODES: readonly Mode[] = ['personal', 'workspaces'];

export interface ModeState {
  mode: Mode;
  /** Active ones. */
  workspaces: number;
}

/** Whether what exists only for several workspaces shows, a workspace's name beside its things too. */
export const severalWorkspaces = (me: Pick<Me, 'mode'>) => me.mode !== 'personal';

export const modeIcon = { personal: 'user', workspaces: 'team' } as const;

export const modeText = (tr: Translate, mode: Mode): { name: string; line: string } =>
  mode === 'personal'
    ? { name: tr('mode.personal'), line: tr('mode.personalLine') }
    : { name: tr('mode.workspaces'), line: tr('mode.workspacesLine') };

/** How many workspaces there are when that keeps a mode from being picked, or null (criteria 4, 8). */
export const modeBlock = (mode: Mode, now: ModeState): number | null =>
  mode === 'personal' && mode !== now.mode && now.workspaces !== 1 ? now.workspaces : null;

/** The reason on the card, beside what the mode is for. */
export function modeBlocked(tr: Translate, mode: Mode, now: ModeState): string | null {
  const n = modeBlock(mode, now);
  if (n === null) return null;
  return n === 0 ? tr('mode.needsAWorkspace') : tr('mode.needsOneWorkspace', { n });
}

/** What the person who tries a blocked mode reads: why, how to free it, and where (criterion 14). */
export function modeHelp(
  tr: Translate,
  mode: Mode,
  now: ModeState,
): { title: string; why: string; how: string; link: { href: string; label: string } } | null {
  const n = modeBlock(mode, now);
  if (n === null) return null;
  const count = n === 0 ? tr('mode.noActiveWorkspace') : tr('mode.activeWorkspaces', { n });
  return {
    title: tr('mode.cantUseNow', { mode: modeText(tr, mode).name }),
    why: `${tr('mode.personalTakes')} ${count}`,
    how: tr(n === 0 ? 'mode.unarchiveAWorkspace' : 'mode.archiveTheOtherWorkspaces'),
    link: { href: WORKSPACES_HREF, label: tr('mode.seeWorkspaces') },
  };
}

/** The list of workspaces, where the super-admin creates, limits and archives them. */
export const WORKSPACES_HREF = '/settings/platform?tab=workspaces';
