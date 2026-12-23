// The operation mode of the installation (91-operation-mode, AD-111): what the panel shows in each
// one. The api refuses on its own what a mode does not take.

import type { Translate } from './i18n';
import type { Me } from './types';

export type Mode = 'individual' | 'business' | 'agencies';
export const MODES: readonly Mode[] = ['individual', 'business', 'agencies'];

/** The modes to pick from. The one for several agencies shows only where it is already in use. */
export const modesOffered = (several: boolean): readonly Mode[] =>
  several ? MODES : MODES.filter((m) => m !== 'agencies');

export interface ModeState {
  mode: Mode;
  /** Active ones. */
  agencies: number;
  companies: number;
}

type WithMode = Pick<Me, 'mode'>;

/** The api of the version before says none: then every screen shows. */
export const modeOf = (me: WithMode): Mode => me.mode ?? 'agencies';
/** Whether what exists only for several agencies shows. */
export const severalAgencies = (me: WithMode) => modeOf(me) === 'agencies';
/** Whether what exists only for several companies shows, a company's name beside its things too. */
export const severalCompanies = (me: WithMode) => modeOf(me) !== 'individual';

export const modeIcon = { individual: 'user', business: 'team', agencies: 'agencies' } as const;

export function modeText(tr: Translate, mode: Mode): { name: string; line: string } {
  switch (mode) {
    case 'individual':
      return { name: tr('mode.individual'), line: tr('mode.individualLine') };
    case 'business':
      return { name: tr('mode.business'), line: tr('mode.businessLine') };
    case 'agencies':
      return { name: tr('mode.agencies'), line: tr('mode.agenciesLine') };
  }
}

/** What the setup calls the name of the first agency and company (criterion 7). */
export function setupNameLabel(tr: Translate, mode: Mode | null): string {
  switch (mode) {
    case 'individual':
      return tr('mode.workspaceName');
    case 'agencies':
      return tr('mode.agencyName');
    default:
      return tr('auth.yourCompanysName');
  }
}

/** What keeps a mode from being picked now, or null (criteria 4, 5, 8). The api checks it again. */
export type ModeBlock = { of: 'agencies' | 'companies'; n: number };
export function modeBlock(mode: Mode, now: ModeState): ModeBlock | null {
  if (mode === now.mode || mode === 'agencies') return null;
  if (now.agencies !== 1) return { of: 'agencies', n: now.agencies };
  if (mode === 'individual' && now.companies !== 1) return { of: 'companies', n: now.companies };
  return null;
}

/** The reason on the card, beside what the mode is for. */
export function modeBlocked(tr: Translate, mode: Mode, now: ModeState): string | null {
  const b = modeBlock(mode, now);
  if (!b) return null;
  if (b.of === 'agencies')
    return b.n === 0 ? tr('mode.needsAnAgency') : tr('mode.needsOneAgency', { n: b.n });
  return b.n === 0 ? tr('mode.needsACompany') : tr('mode.needsOneCompany', { n: b.n });
}

/** What the person who tries a blocked mode reads: why, how to free it, and where (criterion 14). */
export function modeHelp(
  tr: Translate,
  me: Pick<Me, 'isMaster'>,
  mode: Mode,
  now: ModeState,
): {
  title: string;
  why: string;
  how: string;
  link: { href: string; label: string } | null;
} | null {
  const b = modeBlock(mode, now);
  if (!b) return null;
  const title = tr('mode.cantUseNow', { mode: modeText(tr, mode).name });
  const why = tr(mode === 'individual' ? 'mode.individualTakes' : 'mode.businessTakes');
  if (b.of === 'agencies')
    return {
      title,
      why: `${why} ${b.n === 0 ? tr('mode.noActiveAgency') : tr('mode.activeAgencies', { n: b.n })}`,
      how: tr(b.n === 0 ? 'mode.unblockAnAgency' : 'mode.blockTheOtherAgencies'),
      link: { href: '/settings/agency?tab=details', label: tr('mode.seeAgencies') },
    };
  return {
    title,
    why: `${why} ${b.n === 0 ? tr('mode.noActiveCompany') : tr('mode.activeCompanies', { n: b.n })}`,
    // the list of companies is only for a master of the agency
    how: me.isMaster
      ? tr(b.n === 0 ? 'mode.unarchiveACompany' : 'mode.archiveTheOtherCompanies')
      : tr(b.n === 0 ? 'mode.askAMasterToUnarchive' : 'mode.askAMaster'),
    link: me.isMaster
      ? { href: '/settings/agency?tab=companies', label: tr('mode.seeCompanies') }
      : null,
  };
}

/** The brand and the domain of a company, as its two routes answer. */
export interface OwnPanel {
  branding: {
    appName: string | null;
    color: string | null;
    logoUrl: string | null;
    domain: string | null;
  };
  domain: { claim: unknown; live: unknown };
}

/** Whether a company sets anything of its own, an unfinished domain too (criterion 11). */
export const hasOwnPanel = ({ branding: b, domain: d }: OwnPanel) =>
  !!(b.appName || b.color || b.logoUrl || b.domain || d.claim || d.live);

/**
 * The agencies the Agency category works with: with a mode for one, the active one, or every one
 * while none is active, so that one can be unblocked.
 */
export function agenciesShown<T extends { status: string }>(me: WithMode, list: T[]): T[] {
  if (severalAgencies(me)) return list;
  const active = list.filter((a) => a.status === 'active');
  return active.length > 0 ? active : list;
}
