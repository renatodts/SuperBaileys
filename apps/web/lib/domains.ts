// An own domain in Settings > Brand and domain (52-agency-domains). Pure, so the tests reach it.

import type { Translate } from './i18n';

export type DomainStatus = 'pending' | 'verified' | 'active' | 'error';
export interface DomainRecord {
  type: 'TXT' | 'CNAME' | 'A';
  name: string;
  shortName: string | null;
  value: string;
  found: boolean;
  alternative: boolean;
}
export interface DomainView {
  enabled: boolean;
  /** Registration is off and this person, the super-admin, sets the domain directly. */
  byHand?: boolean;
  live: {
    domain: string;
    status: DomainStatus;
    problems: string[];
    checkedAt: string | null;
  } | null;
  claim: {
    domain: string;
    status: DomainStatus;
    problems: string[];
    found: string[];
    records: DomainRecord[];
    root: boolean;
    checkedAt: string | null;
  } | null;
}

export const domainStatuss = (
  tr: Translate,
): Record<DomainStatus, { label: string; tone: '' | 'warn' | 'neutral' }> => ({
  pending: { label: tr('domains.pending'), tone: 'neutral' },
  verified: { label: tr('domains.verified'), tone: 'neutral' },
  active: { label: tr('domains.certificateActive'), tone: '' },
  error: { label: tr('domains.error'), tone: 'warn' },
});

/** One line per problem, saying what to fix (criterion 16). */
export function domainProblemText(tr: Translate, problem: string, found: string[] = []): string {
  switch (problem) {
    case 'lookup_failed':
      return tr('domains.weCouldntLookUpTheDns');
    case 'taken':
      return tr('domains.thisDomainIsAlreadyInUse');
    case 'txt_missing':
      return tr('domains.weHaventFoundTheTxtRecord');
    case 'txt_wrong':
      return tr('domains.theTxtRecordExistsButWith');
    case 'address_missing':
      return tr('domains.theDomainDoesntPointAnywhereYet');
    case 'address_elsewhere':
      return tr('domains.theDomainPointsToAnotherAddress', {
        found: found.length ? ` (${found.join(', ')})` : '',
      });
    case 'address_extra_v6':
      return tr('domains.thereIsAnAaaaRecordPointing');
    case 'address_proxied':
      return tr('domains.theCloudflareProxyIsOnFor');
    case 'certificate':
      return tr('domains.theAddressAnswersButStillWithout');
    case 'unreachable':
      return tr('domains.theAddressDidntAnswerOverHttps');
    case 'other_site':
      return tr('domains.theAddressOpensAnotherSiteNot');
    default:
      return tr('domains.somethingWentWrongWithThisDomain');
  }
}

/** What happens next, under the status of a domain being set up (criterion 15). */
export function domainNextStep(tr: Translate, status: DomainStatus): string | null {
  if (status === 'pending') {
    return tr('domains.dnsCanTakeAFewHours');
  }
  if (status === 'verified') {
    return tr('domains.theDnsIsRightWeAre');
  }
  return null;
}

const ROOT =
  /^[^.\s]+\.([a-z0-9-]+\.br|(com|co|net|org|gov|edu|gob|nom|ltd|plc|or|ne|ac)\.[a-z]{2}|[a-z]{2,})$/;

/** `company.com.br`, `company.com`, any name right under a `.br` category: the address of the business's site, most likely (criterion 14). */
export const looksLikeRoot = (domain: string) => ROOT.test(domain.trim().toLowerCase());

/** The card keeps checking while something is not settled (criterion 15). */
export const needsCheck = (v: DomainView | null) =>
  !!v && (v.claim !== null || (v.live !== null && v.live.status !== 'active'));
