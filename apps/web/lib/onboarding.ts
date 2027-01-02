// The welcome, the tour and the first steps (95-ux-review criteria 13-16): what is shown, and to whom.

import type { TourStep } from '@superbaileys/ui';
import { canWork } from './brand';
import type { MessageKey, Translate } from './i18n';
import { severalWorkspaces } from './mode';
import { numbersHref } from './numbers';
import type { Me } from './types';

type Part = 'tour' | 'steps' | 'star';

/** Whether this person still has it to see. An older api says nothing, and then nothing is shown. */
export const stillToSee = (me: Pick<Me, 'preferences'>, part: Part): boolean =>
  me.preferences?.onboarding !== undefined && !me.preferences.onboarding[part];

/**
 * The invitation to star the project (135-powered-by criteria 4, 5): while the branding is on, until the
 * person answers, and never with the welcome, which only who works in a workspace gets.
 */
export const showsStarInvite = (
  me: Pick<Me, 'preferences' | 'workspaces'>,
  poweredBy: boolean,
): boolean => poweredBy && stillToSee(me, 'star') && !(canWork(me) && stillToSee(me, 'tour'));

export interface FirstSteps {
  number: boolean;
  team: boolean;
  quickReply: boolean;
  flow: boolean;
  conversation: boolean;
}

export interface FirstStep {
  id: keyof FirstSteps;
  done: boolean;
  label: MessageKey;
  why: MessageKey;
  /** Where it is done; the last one is done right here. */
  href?: string;
}

const ALL: readonly Omit<FirstStep, 'done'>[] = [
  {
    id: 'number',
    label: 'onboarding.connectANumber',
    why: 'onboarding.connectANumberWhy',
    href: '/numbers',
  },
  {
    id: 'team',
    label: 'onboarding.inviteTheTeam',
    why: 'onboarding.inviteTheTeamWhy',
    href: '/settings/people',
  },
  {
    id: 'quickReply',
    label: 'onboarding.createAQuickReply',
    why: 'onboarding.createAQuickReplyWhy',
    href: '/settings/service?tab=quick-replies',
  },
  { id: 'flow', label: 'onboarding.buildAFlow', why: 'onboarding.buildAFlowWhy', href: '/bots' },
  {
    id: 'conversation',
    label: 'onboarding.takeAConversation',
    why: 'onboarding.takeAConversationWhy',
  },
];

/** Who works alone has no team to invite (91-operation-mode). */
export const firstStepsOf = (
  me: Pick<Me, 'mode'> & Partial<Pick<Me, 'workspaces'>>,
  done: FirstSteps,
): FirstStep[] => {
  // Devices opens on one workspace: for who is only an agent in some, on one where a number can be added
  const managed = me.workspaces?.find((w) => w.role === 'admin');
  const mixed = managed && me.workspaces?.some((w) => w.role !== 'admin');
  return ALL.filter((s) => s.id !== 'team' || severalWorkspaces(me)).map((s) => ({
    ...s,
    ...(s.id === 'number' && mixed ? { href: numbersHref(managed.id) } : {}),
    done: done[s.id],
  }));
};

/** The tour, in order; a step whose place is not on the person's screen is skipped by `Tour`. */
export function tourSteps(
  tr: Translate,
  me: Pick<Me, 'canManageTeam'>,
  phone: boolean,
): TourStep[] {
  const at = (id: string, title: MessageKey, text: MessageKey, ...target: string[]): TourStep => ({
    id,
    target: (target.length ? target : [id]).map((t) => `[data-tour="${t}"]`),
    title: tr(title),
    text: tr(text),
  });
  return [
    at('views', 'onboarding.viewsTitle', 'onboarding.viewsText'),
    at('filters', 'onboarding.filtersTitle', 'onboarding.filtersText'),
    at(
      'chat',
      'onboarding.chatTitle',
      phone ? 'onboarding.chatTextPhone' : 'onboarding.chatText',
      'chat',
      'conversations',
    ),
    at('nav-contacts', 'onboarding.contactsTitle', 'onboarding.contactsText'),
    at('nav-sales', 'onboarding.salesTitle', 'onboarding.salesText'),
    at(
      'nav-numbers',
      'onboarding.numbersTitle',
      me.canManageTeam ? 'onboarding.numbersText' : 'onboarding.numbersTextAgent',
    ),
    at('nav-bots', 'onboarding.botsTitle', 'onboarding.botsText'),
    at('nav-settings', 'onboarding.settingsTitle', 'onboarding.settingsText'),
    at('menu', 'onboarding.menuTitle', 'onboarding.menuText'),
    at('profile', 'onboarding.profileTitle', 'onboarding.profileText'),
  ];
}
