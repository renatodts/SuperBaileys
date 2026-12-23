// The operation mode of the installation (91-operation-mode, AD-111): what the panel shows in each
// one. The api refuses on its own what a mode does not take.

import type { Translate } from './i18n';
import type { Me } from './types';

export type Mode = 'individual' | 'business' | 'agencies';
export const MODES: readonly Mode[] = ['individual', 'business', 'agencies'];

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

export const modeIcon = { individual: 'user', business: 'company', agencies: 'agencies' } as const;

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

/** Why a mode cannot be picked now, or null (criteria 4, 5, 8). The api checks it again. */
export function modeBlocked(tr: Translate, mode: Mode, now: ModeState): string | null {
  if (mode === now.mode || mode === 'agencies') return null;
  if (now.agencies === 0) return tr('mode.noActiveAgency');
  if (now.agencies > 1) return tr('mode.activeAgencies', { n: now.agencies });
  if (mode === 'business') return null;
  if (now.companies === 0) return tr('mode.noActiveCompany');
  if (now.companies > 1) return tr('mode.activeCompanies', { n: now.companies });
  return null;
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
