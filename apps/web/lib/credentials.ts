// The credential vault (51-http-integrations S1): the shapes of `/http-credentials` and the
// Portuguese text of what it answers. A saved secret never comes back, so a form never holds it.

import type { Translate } from './i18n';

export const CREDENTIAL_NAME_MAX = 60;

export type CredentialKind = 'header' | 'bearer' | 'basic';

export const kindLabels = (tr: Translate): Record<CredentialKind, string> => ({
  header: tr('credentials.apiKey'),
  bearer: tr('credentials.bearerToken'),
  basic: tr('credentials.userAndPassword'),
});

export interface Credential {
  id: string;
  name: string;
  kind: CredentialKind;
  host: string;
  headerName: string | null;
  /** Names of the flows that use it. */
  flows: string[];
}

export interface CredentialDraft {
  name: string;
  kind: CredentialKind;
  host: string;
  headerName: string;
  value: string;
  username: string;
  password: string;
}

export const EMPTY_CREDENTIAL: CredentialDraft = {
  name: '',
  kind: 'header',
  host: '',
  headerName: '',
  value: '',
  username: '',
  password: '',
};

export const draftOfCredential = (c: Credential): CredentialDraft => ({
  ...EMPTY_CREDENTIAL,
  name: c.name,
  kind: c.kind,
  host: c.host,
  headerName: c.headerName ?? '',
});

/** The request body of a save: a secret left blank is not sent, so the stored one stays. */
export function credentialBody(d: CredentialDraft): Record<string, unknown> {
  const secret =
    d.kind === 'basic'
      ? d.username || d.password
        ? { username: d.username, password: d.password }
        : null
      : d.value
        ? { value: d.value }
        : null;
  return {
    name: d.name.trim(),
    kind: d.kind,
    host: d.host.trim(),
    ...(d.kind === 'header' ? { headerName: d.headerName.trim() } : {}),
    ...(secret ? { secret } : {}),
  };
}

const fieldTexts = (tr: Translate): Record<string, string> => ({
  name: tr('credentials.enterANameOfUpTo'),
  host: tr('credentials.enterTheSystemsAddressLikeApi'),
  headerName: tr('credentials.enterTheHeaderNameLikeX'),
  secret: tr('credentials.checkTheKeyOrPasswordIt'),
});

const flowNames = (body: Record<string, unknown>) =>
  Array.isArray(body.flows) ? body.flows.map(String).join(', ') : '';

export function credentialErrorText(
  tr: Translate,
  code: string | undefined,
  body: Record<string, unknown> = {},
): string {
  switch (code) {
    case 'invalid_credential':
      return fieldTexts(tr)[String(body.field)] ?? tr('common.checkTheFieldsAValueIs');
    case 'secret_required':
      return tr('credentials.enterTheKeyOrPasswordAgain');
    case 'name_taken':
      return tr('credentials.aCredentialWithThisNameAlready');
    case 'too_many_credentials':
      return tr('credentials.limitOf50CredentialsReached');
    case 'credential_in_use':
      return tr('credentials.thisCredentialIsInUseIn', { flowNames: flowNames(body) });
    case 'invalid_request':
      return tr('common.checkTheFieldsAValueIs');
    case 'forbidden':
      return tr('common.youDontHavePermissionToDo');
    case 'not_found':
      return tr('credentials.credentialNotFound');
    default:
      return tr('common.couldntFinishTryAgain');
  }
}

export const usesText = (tr: Translate, n: number): string =>
  n === 0
    ? tr('credentials.noFlowUsesIt')
    : n === 1
      ? tr('credentials.usedIn1Flow')
      : tr('credentials.usedInNFlows', { n });
