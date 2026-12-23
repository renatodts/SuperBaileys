// Wording and small rules of the account screens (05-accounts). Pure, so the tests reach them.

import { dateText, dateTimeText, dayMonthText, numberText, timeText } from './dates';
import type { Translate } from './i18n';
import { isCurrency } from './i18n/currency';
import { joinNames } from './join-names';
import { MODES, modeText } from './mode';
import { currencyText } from './money';
import { erasedSentence, privacySentence } from './privacy';
import { dealActivityText } from './sales';
import { storeAuditText } from './store';

export type InviteRole = 'master' | 'admin' | 'agent';
export type LimitKind = 'companies' | 'numbers' | 'users';

export const roleLabels = (tr: Translate): Record<InviteRole, string> => ({
  master: tr('accounts.agencyMaster'),
  admin: tr('accounts.companyAdmin'),
  agent: tr('accounts.attendant'),
});

// ------------------------------------------------ every account, for the super-admin (90-account-list)

export type Permission = 'super' | InviteRole | null;
export interface AccountPage {
  items: { id: string; name: string; email: string; permission: Permission }[];
  total: number;
  page: number;
  pageSize: number;
}
export interface AccountAgency {
  id: string;
  name: string;
  status: 'active' | 'blocked';
  /** How many active companies a master has; null for who is not one. */
  masterOf: number | null;
  companies: { id: string; name: string; status: 'active' | 'archived'; role: 'admin' | 'agent' }[];
}
export interface AccountDetails {
  id: string;
  name: string;
  email: string;
  isSuperAdmin: boolean;
  createdAt: string;
  agencies: AccountAgency[];
  stats: {
    lastSignInAt: string | null;
    sessions: number;
    openConversations: number;
    messagesSent: number;
  };
}

export const permissionText = (tr: Translate, p: Permission): string =>
  p === 'super' ? tr('admin.superAdmin') : p ? roleLabels(tr)[p] : tr('settings.noAccess');

/** The lines of one agency: a master's single one, or each company with the role in it. */
export const agencyAccess = (tr: Translate, a: AccountAgency) =>
  a.masterOf !== null
    ? [
        {
          id: a.id,
          name: roleLabels(tr).master,
          detail: tr('settings.nCompanies', { n: a.masterOf }),
          archived: false,
        },
      ]
    : a.companies.map((c) => ({
        id: c.id,
        name: c.name,
        detail: roleLabels(tr)[c.role],
        archived: c.status === 'archived',
      }));

/** The numbers of an account, in the order they show. */
export const accountStats = (tr: Translate, a: AccountDetails): [string, string][] => [
  [tr('admin.accountCreated'), dateText(tr, a.createdAt)],
  [
    tr('admin.lastSignIn'),
    a.stats.lastSignInAt ? dateTimeText(tr, a.stats.lastSignInAt) : tr('admin.never'),
  ],
  [tr('admin.activeSessions'), numberText(tr, a.stats.sessions)],
  [tr('admin.openConversations'), numberText(tr, a.stats.openConversations)],
  [tr('admin.messagesIn30Days'), numberText(tr, a.stats.messagesSent)],
];

/** Roles a manager may invite (PO Q6: a company admin invites only agents). */
export const invitableRoles = (isMaster: boolean): InviteRole[] =>
  isMaster ? ['master', 'admin', 'agent'] : ['agent'];

const limitNames = (tr: Translate): Record<LimitKind, string> => ({
  companies: tr('accounts.companies'),
  numbers: tr('accounts.numbers'),
  users: tr('accounts.users'),
});

/** Criteria 13, 14: "Company limit reached (2). Talk to the platform administrator." */
export const limitText = (tr: Translate, kind: LimitKind, max: number) =>
  tr('accounts.youHaveReachedTheLimitOf', { limitname: limitNames(tr)[kind], max });

/** Prefills the agency identifier from its name (criterion 5). */
export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** Reads a limit input: blank is "no limit", else a whole number from 0. */
export function parseLimitInput(raw: string): number | null | 'invalid' {
  const v = raw.trim();
  if (!v) return null;
  if (!/^\d+$/.test(v)) return 'invalid';
  return Number(v);
}

export const inviteLink = (origin: string, token: string) => `${origin}/invite/${token}`;
export const resetLink = (origin: string, token: string) => `${origin}/reset/${token}`;

export const onceNote = (tr: Translate) => tr('accounts.thisLinkIsValidFor7');
export const resetNote = (tr: Translate) => tr('accounts.thisLinkIsValidFor24');
export const inviteGone = (tr: Translate) => tr('accounts.thisInvitationHasExpiredWasAlready');

/** Messages of the account routes' error codes. */
/** "12/28 at 2:30 PM" in the reader's time zone. */
const dayText = (tr: Translate, iso: unknown) => {
  const d = new Date(String(iso ?? ''));
  if (Number.isNaN(d.getTime())) return tr('accounts.aFewDaysFromNow');
  return tr('accounts.daymonthAtTime', { dayMonth: dayMonthText(tr, d), time: timeText(tr, d) });
};

export function accountErrorText(
  tr: Translate,
  code: string | undefined,
  body: Record<string, unknown> = {},
) {
  switch (code) {
    case 'limit_reached':
      return limitText(tr, body.limit as LimitKind, Number(body.max));
    // 91-operation-mode criteria 4 to 6
    case 'currency_store':
      return tr('currency.storeOn');
    case 'mode_too_small':
      return tr('mode.tooSmall');
    case 'mode_single_agency':
      return tr('mode.singleAgency');
    case 'mode_single_company':
      return tr('mode.singleCompany');
    case 'slug_taken':
      return tr('accounts.thisIdentifierIsAlreadyInUse');
    case 'already_member':
      return tr('accounts.thisPersonAlreadyHasThisAccess');
    case 'last_master':
      return tr('accounts.theAgencyNeedsAtLeastOne');
    // 29-accounts-security criteria 7, 14
    case 'last_admin':
      return tr('accounts.thisCompanyNeedsAtLeastOne');
    case 'agency_blocked':
      return tr('accounts.thisInvitationCantBeAcceptedNow');
    case 'company_archived':
      return tr('accounts.thisInvitationCantBeAcceptedNow2');
    case 'not_in_agency':
      return tr('accounts.thisPersonIsntInTheAgency');
    case 'invalid_signature':
      return tr('accounts.useUpTo40CharactersIn');
    case 'weak_password':
      return tr('accounts.thePasswordNeedsAtLeast12');
    case 'invalid_credentials':
      return tr('accounts.currentPasswordIsIncorrect');
    case 'invalid_code':
      return tr('accounts.incorrectInstallationCodeCheckTheApi');
    case 'already_set_up':
      return tr('accounts.thisInstallationAlreadyHasASuper');
    case 'email_taken':
      return tr('accounts.anAccountWithThisEmailAlready');
    case 'too_many_attempts':
      return tr('accounts.tooManyAttemptsTryAgainIn');
    case 'forbidden':
      return tr('common.youDontHavePermissionToDo');
    case 'not_found':
      return tr('accounts.notFoundRefreshThePage');
    case 'used':
    case 'expired':
    case 'revoked':
      return inviteGone(tr);
    case 'wrong_account':
      return tr('accounts.thisInvitationIsForEmailSign', {
        email: String(body.email ?? tr('accounts.anotherEmail')),
      });
    case 'invalid_request':
      return tr('accounts.checkTheFieldsAndTryAgain');
    // 06-white-label criteria 8, 14, 20
    case 'domain_taken':
      return tr('accounts.thisDomainAlreadyBelongsToAnother');
    // 52-agency-domains
    case 'domains_disabled':
      return tr('accounts.domainRegistrationIsTurnedOffAsk');
    case 'domain_limit':
      return tr('accounts.theDomainChangedTooManyTimes', { day: dayText(tr, body.retryAt) });
    case 'workspace_has_domain':
      return tr('domains.workspaceHasDomain');
    case 'domain_in_use':
      return tr('accounts.youAreUsingThisDomainRight');
    case 'invalid_domain':
      return tr('accounts.invalidDomain');
    case 'low_contrast':
      return tr('accounts.thisColorMakesTheButtonText');
    case 'unsupported_image':
    case 'too_large':
      return tr('accounts.useAPngJpegOrWebp');
    case 'storage_unavailable':
      return tr('accounts.theFileCouldntBeStoredRight');
    default:
      return tr('common.somethingWentWrongTryAgain');
  }
}

export interface AuditItem {
  id: string;
  at: string;
  agency: { id: string; name: string } | null;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string | null;
  detail: Record<string, unknown>;
}

const modeWord = (tr: Translate, m: unknown) => {
  const known = MODES.find((x) => x === m);
  return known ? modeText(tr, known).name : String(m ?? '');
};
const currencyWord = (tr: Translate, c: unknown) =>
  isCurrency(c) ? currencyText(tr, c) : String(c ?? '');
const roleWord = (tr: Translate, r: unknown) => roleLabels(tr)[r as InviteRole] ?? String(r ?? '');

const credentialParts = (tr: Translate): Record<string, string> => ({
  name: tr('accounts.name'),
  kind: tr('accounts.type'),
  host: tr('accounts.address'),
  headerName: tr('accounts.header'),
  secret: tr('accounts.secret'),
});

/** One Portuguese sentence per audit row (criterion 33). */
export function auditSentence(tr: Translate, item: AuditItem): string {
  const d = item.detail;
  const who = item.actorName;
  const s = (k: string) => String(d[k] ?? '');
  const erased = erasedSentence(tr, item, who);
  if (erased) return erased;
  const where = d.companyName
    ? tr('accounts.inCompanyname', { companyName: s('companyName') })
    : '';
  const privacy = privacySentence(tr, item, who, where);
  if (privacy) return privacy;
  const names = (k: string) => {
    const list = d[k];
    if (!Array.isArray(list)) return '';
    return list.length
      ? tr('accounts.peopleList', { list: list.join(', ') })
      : tr('accounts.noPeople');
  };
  // 75-queue-bot: the bot of a queue, only when this change is about it
  const withBot = (text: string) =>
    d.bot === undefined
      ? text
      : d.bot === null
        ? tr('accounts.withNoBot', { text })
        : tr('accounts.withTheBot', { text, bot: s('bot') });
  switch (item.action) {
    case 'setup.completed':
      return tr('accounts.whoCompletedTheFirstInstallation', { who });
    case 'instance.mode_changed':
      return tr('mode.whoChangedTheMode', {
        who,
        from: modeWord(tr, d.from),
        to: modeWord(tr, d.to),
      });
    case 'instance.currency_changed':
      return tr('currency.whoChanged', {
        who,
        from: currencyWord(tr, d.from),
        to: currencyWord(tr, d.to),
      });
    case 'instance.branding_updated':
      return tr('settings.whoChangedTheDefaultBrand', { who });
    case 'agency.created':
      return tr('accounts.whoCreatedTheAgencyName', { who, name: s('name') });
    case 'agency.updated':
      return tr('accounts.whoChangedTheAgencysNameOr', { who });
    case 'agency.branding_updated':
      return tr('accounts.whoChangedTheAgencysBrand', { who });
    case 'agency.domain_set': {
      const to = d.to ? String(d.to) : null;
      return to
        ? tr('accounts.whoSetTheCustomDomainTo', { who, to })
        : tr('accounts.whoRemovedTheCustomDomain', { who });
    }
    case 'agency.domain_requested':
      return tr('accounts.whoRegisteredTheDomainDomain', { who, domain: s('domain') });
    case 'agency.domain_verified':
      return tr('accounts.whoVerifiedTheDomainDomain', { who, domain: s('domain') });
    case 'agency.domain_cancelled':
      return tr('accounts.whoCanceledTheRegistrationOfThe', { who, domain: s('domain') });
    case 'company.branding_updated':
      return tr('accounts.whoChangedTheBrandOfCompany', { who, company: s('company') });
    case 'company.domain_set': {
      const to = d.to ? String(d.to) : null;
      return to
        ? tr('accounts.whoSetTheDomainOfCompanyTo', { who, company: s('company'), to })
        : tr('accounts.whoRemovedTheDomainOfCompany', { who, company: s('company') });
    }
    case 'company.domain_requested':
      return tr('accounts.whoRegisteredTheDomainForCompany', {
        who,
        domain: s('domain'),
        company: s('company'),
      });
    case 'company.domain_verified':
      return tr('accounts.whoVerifiedTheDomainForCompany', {
        who,
        domain: s('domain'),
        company: s('company'),
      });
    case 'company.domain_cancelled':
      return tr('accounts.whoCanceledTheDomainForCompany', {
        who,
        domain: s('domain'),
        company: s('company'),
      });
    case 'agency.blocked':
      return tr('accounts.whoBlockedTheAgencyName', { who, name: s('name') });
    case 'agency.unblocked':
      return tr('accounts.whoUnblockedTheAgencyName', { who, name: s('name') });
    case 'company.created':
      return tr('accounts.whoCreatedTheCompanyName', { who, name: s('name') });
    case 'company.renamed':
      return tr('accounts.whoRenamedTheCompanyFromTo', { who, from: s('from'), to: s('to') });
    case 'company.limits_changed':
      return tr('accounts.whoChangedTheCompanysLimits', { who, name: s('name') });
    case 'company.archived':
      return tr('accounts.whoArchivedTheCompanyName', { who, name: s('name') });
    case 'company.erased':
      return tr('accounts.whoErasedTheCompanyName', { who, name: s('name') });
    case 'user.erased':
      return tr('accounts.whoErasedTheAccountOf', { who, name: s('name') });
    case 'company.unarchived':
      return tr('accounts.whoUnarchivedTheCompanyName', { who, name: s('name') });
    case 'invitation.created':
      return tr('accounts.whoInvitedEmailAsRolewordWhere', {
        who,
        email: s('email'),
        roleWord: roleWord(tr, d.role),
        where,
      });
    case 'invitation.revoked':
      return tr('accounts.whoCanceledTheInvitationForEmail', { who, email: s('email') });
    case 'invitation.accepted':
      return tr('accounts.whoAcceptedTheInvitationAsRoleword', {
        who,
        roleWord: roleWord(tr, d.role),
      });
    // 29-accounts-security criterion 19: an admin stepping down or leaving on their own
    case 'member.role_changed':
      if (d.self)
        return tr('accounts.whoBecameRolewordWhere', {
          who,
          roleWord: roleWord(tr, d.role),
          where,
        });
      return tr('accounts.whoSetNameAsRolewordWhere', {
        who,
        name: s('name'),
        roleWord: roleWord(tr, d.role),
        where,
      });
    case 'member.removed':
      if (d.self) return tr('accounts.whoLeftCompanyname', { who, companyName: s('companyName') });
      return tr('accounts.whoRemovedNameCompanyname', {
        who,
        name: s('name'),
        companyName: d.companyName
          ? tr('accounts.fromCompanyname', { companyName: s('companyName') })
          : '',
      });
    case 'master.added':
      return tr('accounts.whoMadeNameAnAgencyMaster', { who, name: s('name') });
    case 'master.removed':
      return tr('accounts.whoRemovedNameAsAnAgency', { who, name: s('name') });
    case 'password_reset.created':
      return tr('accounts.whoGeneratedANewPasswordLink', { who, name: s('name') });
    case 'password_reset.used':
      return tr('accounts.whoSetANewPassword', { who });
    case 'user.login':
      return tr('accounts.whoSignedIn', { who });
    // 57-inbox-replies
    case 'quick_reply.created':
      return tr('accounts.whoCreatedTheQuickReplyShortcut', { who, shortcut: s('shortcut') });
    case 'quick_reply.updated':
      return tr('accounts.whoChangedTheQuickReplyShortcut', { who, shortcut: s('shortcut') });
    case 'quick_reply.deleted':
      return tr('accounts.whoDeletedTheQuickReplyShortcut', { who, shortcut: s('shortcut') });
    // 58-inbox-queues criterion 2
    case 'queue.created':
      return withBot(
        tr('accounts.whoCreatedTheQueueNameValue', {
          who,
          name: s('name'),
          value: names('members'),
        }),
      );
    case 'queue.updated':
      return withBot(
        d.from
          ? tr('accounts.whoRenamedTheQueueFromTo', {
              who,
              from: s('from'),
              name: s('name'),
              value: names('members'),
            })
          : tr('accounts.whoChangedTheQueueNameValue', {
              who,
              name: s('name'),
              value: names('members'),
            }),
      );
    case 'queue.deleted':
      return tr('accounts.whoDeletedTheQueueName', { who, name: s('name') });
    case 'number.queue':
      return d.queueName
        ? tr('accounts.whoPutTheNumberLabelIn', {
            who,
            label: s('label'),
            queueName: s('queueName'),
          })
        : tr('accounts.whoTookTheNumberLabelOut', { who, label: s('label') });
    case 'number.typing':
      return d.on
        ? tr('accounts.whoTurnedOnTheCustomerTyping', { who, label: s('label') })
        : tr('accounts.whoTurnedOffTheCustomerTyping', { who, label: s('label') });
    case 'number.created':
      return tr('accounts.whoAddedTheNumberLabel', { who, label: s('label') });
    // 26-history-sync
    case 'number.history_sync':
      return tr('accounts.whoRequestedTheRecentHistoryOf', {
        who,
        queued: s('queued'),
        days: s('days'),
      });
    // 08-crm
    case 'contacts.import':
      return tr('accounts.whoImportedFilenameCreatedNewUpdated', {
        who,
        fileName: s('fileName') || tr('accounts.aCsv'),
        created: s('created'),
        updated: s('updated'),
        skipped: s('skipped'),
      });
    // 61-crm-tools
    case 'contacts.export': {
      const n = Number(d.count ?? 0);
      const part = joinNames(tr, [
        ...(d.search ? [tr('accounts.search')] : []),
        ...(d.tag ? [tr('accounts.tag')] : []),
      ]);
      return tr('accounts.whoExportedNContactPart', {
        who,
        n,
        part: part ? tr('accounts.filteredByPart', { part }) : '',
      });
    }
    case 'conversation.start':
      return tr('accounts.whoStartedAConversationWithContact', {
        who,
        contact: s('contact') || tr('accounts.aContact'),
        number: s('number'),
      });
    // 93-privacy
    case 'contact.erase':
      return tr('privacy.whoErased', { who });
    case 'contact.create':
      return tr('accounts.whoCreatedAContact', { who });
    case 'store_order.link':
      return tr('orders.whoLinked', { who, number: s('number') });
    case 'contact.update':
      return tr('accounts.whoChangedAContact', { who });
    case 'contact.import':
      return d.created
        ? tr('accounts.whoImportedAContact', { who })
        : tr('accounts.whoUpdatedAContactByCsv', { who });
    case 'contact.delete':
      return tr('accounts.whoDeletedTheContactName', { who, name: s('name') || s('phone') });
    // 60-contact-merge
    case 'contact.merge': {
      const other = d.other as { name?: string; phone?: string } | undefined;
      return tr('accounts.whoMergedTheContactOtherInto', {
        who,
        other: other?.name || other?.phone || '',
        name: s('name') || s('phone'),
      });
    }
    case 'contact.not_duplicate':
      return tr('accounts.whoMarkedTwoContactsAsDifferent', { who });
    case 'contact.tag_add':
      return tr('accounts.whoAddedTheTagTagTo', { who, tag: s('tag') });
    case 'contact.tag_remove':
      return tr('accounts.whoRemovedTheTagTagFrom', { who, tag: s('tag') });
    case 'tag.create':
      return tr('accounts.whoCreatedTheTagName', { who, name: s('name') });
    case 'tag.update':
      return tr('accounts.whoChangedATag', { who });
    case 'tag.delete':
      return tr('accounts.whoDeletedTheTagName', { who, name: s('name') });
    // 64-tag-suggestions
    case 'tag.suggestion_apply': {
      const n = Number(d.contacts ?? 0);
      return tr('accounts.whoAppliedTheSuggestedTagName', { who, name: s('name'), n });
    }
    case 'tag.suggestion_dismiss':
      return tr('accounts.whoDismissedTheSuggestedTagName', { who, name: s('name') });
    case 'tag.merge':
      return tr('accounts.whoJoinedTheTagOtherInto', { who, other: s('other'), name: s('name') });
    case 'tag.keep_apart':
      return tr('accounts.whoKeptTheTagsJoinnamesSeparate', {
        who,
        joinNames: Array.isArray(d.names) ? joinNames(tr, d.names.map(String)) : '',
      });
    case 'custom_field.create':
      return tr('accounts.whoCreatedTheFieldLabel', { who, label: s('label') });
    case 'custom_field.update':
      // 41-base-components criterion 12
      if ('after' in d) return tr('accounts.whoChangedThePositionOfThe', { who, key: s('key') });
      return tr('accounts.whoChangedTheFieldKey', { who, key: s('key') });
    case 'custom_field.delete':
      return tr('accounts.whoDeletedTheFieldLabel', { who, label: s('label') });
    // 34-ai-extra-tools criteria 8, 9
    case 'contact.ai_autofill':
      return d.to
        ? tr('accounts.whoTurnedOffAiAutofillFor', { who })
        : tr('accounts.whoTurnedOnAiAutofillFor', { who });
    case 'company.ai_autofill':
      return d.to
        ? tr('accounts.whoTurnedOnAiAutofillFor2', { who })
        : tr('accounts.whoTurnedOffAiAutofillFor2', { who });
    case 'contact.bot':
      return d.to
        ? tr('accounts.whoTurnedOnDontUseBot', { who })
        : tr('accounts.whoTurnedOffDontUseBot', { who });
    // 09-sales: the deal's history sentences, one set for both screens (19-agent-docs criterion 22)
    case 'deal.create':
    case 'deal.move':
    case 'deal.status':
    case 'deal.update':
    case 'deal.items':
    case 'deal.terms':
    case 'deal.store_loss':
    case 'deal.link_renew':
    case 'deal.link_send':
    case 'deal.delete':
      return dealActivityText(tr, {
        id: item.id,
        action: item.action,
        actorName: who,
        detail: d,
        createdAt: item.at,
      });
    // 63-sales-pipelines
    case 'pipeline.create':
      return tr('accounts.whoCreatedThePipelineName', { who, name: s('name') });
    case 'pipeline.update':
      if (d.isDefault) return tr('accounts.whoMadeThePipelineNameThe', { who, name: s('name') });
      if ('after' in d) return tr('accounts.whoChangedThePositionOfThe2', { who, name: s('name') });
      return tr('accounts.whoRenamedThePipelineFromTo', { who, from: s('from'), to: s('to') });
    case 'pipeline.delete':
      return tr('accounts.whoDeletedThePipelineName', { who, name: s('name') });
    case 'deal_field.create':
      return tr('accounts.whoCreatedTheDealFieldLabel', { who, label: s('label') });
    case 'deal_field.update':
      if ('after' in d) return tr('accounts.whoChangedThePositionOfThe3', { who, key: s('key') });
      return tr('accounts.whoChangedTheDealFieldKey', { who, key: s('key') });
    case 'deal_field.delete':
      return tr('accounts.whoDeletedTheDealFieldLabel', { who, label: s('label') });
    case 'stage.create':
      return tr('accounts.whoCreatedTheStageNameIn', { who, name: s('name') });
    case 'stage.update':
      if (d.move || 'after' in d)
        return tr('accounts.whoMovedTheStageNameIn', { who, name: s('name') });
      return tr('accounts.whoRenamedTheStageFromTo', { who, from: s('from'), to: s('to') });
    case 'stage.delete':
      return tr('accounts.whoDeletedTheStageNameFrom', { who, name: s('name') });
    // 11-bot
    case 'group.bot':
      return d.agent
        ? tr('accounts.whoChoseTheBotAgentFor', { who, agent: s('agent') })
        : tr('accounts.whoRemovedTheBotFromA', { who });
    case 'bot_agent.create':
      return tr('accounts.whoCreatedTheBotName', { who, name: s('name') });
    case 'bot_agent.update':
      return tr('accounts.whoChangedTheBotName', { who, name: s('name') });
    case 'bot_agent.delete':
      return tr('accounts.whoDeletedTheBotName', { who, name: s('name') });
    // 54-number-bot
    case 'number.bot':
      if (!d.agent)
        return tr('accounts.whoRemovedTheBotFromFrom', { who, from: s('from'), label: s('label') });
      return d.from
        ? tr('accounts.whoChangedTheBotOfThe', {
            who,
            label: s('label'),
            from: s('from'),
            agent: s('agent'),
          })
        : tr('accounts.whoChoseTheBotAgentFor2', { who, agent: s('agent'), label: s('label') });
    // until 54-number-bot; old rows stay readable
    case 'bot_agent.numbers': {
      const list = (k: string) => (Array.isArray(d[k]) ? (d[k] as unknown[]).map(String) : []);
      const parts = [
        list('linked').length
          ? tr('accounts.turnedOnList', { list: list('linked').join(', ') })
          : '',
        list('unlinked').length
          ? tr('accounts.turnedOffList', { list: list('unlinked').join(', ') })
          : '',
      ].filter(Boolean);
      return parts.length
        ? tr('accounts.whoChangedTheNumbersOfThe', {
            who,
            name: s('name'),
            parts: parts.join('; '),
          })
        : tr('accounts.whoChangedTheNumbersOfThe2', { who, name: s('name') });
    }
    // 50-bot-builder
    case 'bot_builder.apply':
    case 'bot_builder.undo': {
      const list = (k: string) => (Array.isArray(d[k]) ? (d[k] as unknown[]).map(String) : []);
      const undo = item.action === 'bot_builder.undo';
      const names = (k: string) => list(k).join(', ');
      const parts = (
        undo
          ? [
              names('deleted') && tr('accounts.deletedValue', { value: names('deleted') }),
              names('restored') && tr('accounts.restoredValue', { value: names('restored') }),
            ]
          : [
              names('created') && tr('accounts.createdValue', { value: names('created') }),
              names('changed') && tr('accounts.changedValue', { value: names('changed') }),
            ]
      )
        .filter(Boolean)
        .join('; ');
      const what = undo
        ? tr('accounts.whoUndidAChangeAppliedBy', { who })
        : tr('accounts.whoAppliedABuilderProposal', { who });
      return parts ? `${what}: ${parts}` : what;
    }
    // 13-ai-agents, 18-ai-tools
    case 'ai_connection.create':
      return tr('accounts.whoCreatedTheAiConnectionName', { who, name: s('name') });
    case 'ai_connection.update':
      return tr('accounts.whoChangedAnAiConnection', { who });
    case 'ai_connection.allow':
      return tr('accounts.whoAllowedAnAiConnection', {
        who,
        name: s('name'),
        workspace: s('workspace'),
      });
    case 'ai_connection.disallow':
      return tr('accounts.whoDisallowedAnAiConnection', {
        who,
        name: s('name'),
        workspace: s('workspace'),
      });
    case 'ai_connection.delete':
      return tr('accounts.whoDeletedTheAiConnectionName', { who, name: s('name') });
    case 'ai_agent.create':
      return d.duplicateOf
        ? tr('accounts.whoDuplicatedAnAiAgentAs', { who, name: s('name') })
        : tr('accounts.whoCreatedTheAiAgentName', { who, name: s('name') });
    case 'ai_agent.update':
      return tr('accounts.whoChangedTheAiAgentName', { who, name: s('name') });
    case 'ai_agent.delete':
      return tr('accounts.whoDeletedTheAiAgentName', { who, name: s('name') });
    case 'transcription.update':
      if (d.cleared) {
        return d.wasEnabled
          ? tr('accounts.whoTurnedOffAudioTranscriptionAnd', { who })
          : tr('accounts.whoClearedTheAudioTranscriptionConnection', { who });
      }
      return d.enabled
        ? tr('accounts.whoTurnedOnAudioTranscriptionWith', { who, connection: s('connection') })
        : tr('accounts.whoTurnedOffAudioTranscription', { who });
    case 'ai_skill.create':
      return tr('accounts.whoCreatedTheSkillName', { who, name: s('name') });
    case 'ai_skill.update':
      return tr('accounts.whoChangedTheSkillName', { who, name: s('name') });
    case 'ai_skill.delete':
      return tr('accounts.whoDeletedTheSkillName', { who, name: s('name') });
    case 'kb_document.create':
      return tr('accounts.whoAddedTheDocumentTitleTo', { who, title: s('title') });
    case 'kb_document.update':
      return tr('accounts.whoChangedTheDocumentTitleIn', { who, title: s('title') });
    case 'kb_document.refresh':
      return tr('accounts.whoRefreshedThePageTitleIn', { who, title: s('title') });
    case 'kb_document.delete':
      return tr('accounts.whoDeletedTheDocumentTitleFrom', { who, title: s('title') });
    case 'ai_global_skill.create':
      return tr('accounts.whoCreatedTheGlobalSkillName', { who, name: s('name') });
    case 'ai_global_skill.update':
      return tr('accounts.whoChangedTheGlobalSkillName', { who, name: s('name') });
    case 'ai_global_skill.delete':
      return tr('accounts.whoDeletedTheGlobalSkillName', { who, name: s('name') });
    case 'mcp_server.create':
      return tr('accounts.whoAddedTheMcpServerName', { who, name: s('name'), where });
    case 'mcp_server.update':
      return tr('accounts.whoChangedTheMcpServerName', { who, name: s('name'), where });
    case 'mcp_server.delete':
      return tr('accounts.whoDeletedTheMcpServerName', { who, name: s('name'), where });
    case 'store.create':
    case 'store.update':
    case 'store.on':
    case 'store.off':
    case 'store.sending_on':
    case 'store.sending_off':
    case 'store.rules':
    case 'store.messages':
      return storeAuditText(tr, item.action, who, d, where);
    case 'http_credential.create':
      return tr('accounts.whoCreatedTheCredentialNameHost', {
        who,
        name: s('name'),
        host: s('host'),
        where,
      });
    case 'http_credential.update': {
      const parts = (Array.isArray(d.changed) ? d.changed : [])
        .map((c) => credentialParts(tr)[String(c)])
        .filter(Boolean)
        .join(', ');
      return tr('accounts.whoChangedTheCredentialNameParts', {
        who,
        name: s('name'),
        parts: parts ? ` (${parts})` : '',
        where,
      });
    }
    case 'http_credential.delete':
      return tr('accounts.whoDeletedTheCredentialNameWhere', { who, name: s('name'), where });
    case 'ai_global_mcp.create':
      return tr('accounts.whoAddedTheGlobalMcpServer', { who, name: s('name') });
    case 'ai_global_mcp.update':
      return tr('accounts.whoChangedTheGlobalMcpServer', { who, name: s('name') });
    case 'ai_global_mcp.delete':
      return tr('accounts.whoDeletedTheGlobalMcpServer', { who, name: s('name') });
    case 'agency_ai_hidden.update':
      return tr('accounts.whoChangedWhatTheAgencyHides', { who });
    case 'workspace_ai_hidden.update':
      return tr('accounts.whoChangedWhatTheWorkspaceHides', { who });
    case 'ai_settings.update':
      return tr('accounts.whoChangedTheInstallationsAiSettings', { who });
    default:
      return `${who}: ${item.action}`;
  }
}

/** "20/12/2026 14:05" in America/Sao_Paulo (criterion 33). */
export function auditTime(tr: Translate, iso: string): string {
  return dateTimeText(tr, iso, { timeZone: 'America/Sao_Paulo' });
}

/** Where the login page may send the user back to: an invite, or a store's link to a conversation. */
export function safeNext(next: string | null): string {
  return next && /^\/(invite\/[A-Za-z0-9_-]{1,128}|c\/[0-9a-f-]{36})$/.test(next) ? next : '/';
}

/** Active companies a person is not in yet; empty hides "Add to a company" (45-default-org criterion 11). */
export function companiesToAdd<T extends { id: string }>(
  active: T[],
  person: { companies: { id: string }[] },
): T[] {
  const mine = new Set(person.companies.map((c) => c.id));
  return active.filter((c) => !mine.has(c.id));
}
