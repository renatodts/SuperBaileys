// The credential vault (51-http-integrations S1): the shapes of `/http-credentials` and the
// Portuguese text of what it answers. A saved secret never comes back, so a form never holds it.

export const CREDENTIAL_NAME_MAX = 60;

export type CredentialKind = 'header' | 'bearer' | 'basic';

export const KIND_LABEL: Record<CredentialKind, string> = {
  header: 'Chave de API',
  bearer: 'Token Bearer',
  basic: 'Usuário e senha',
};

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

const FIELD_TEXT: Record<string, string> = {
  name: 'Informe um nome de até 60 caracteres.',
  host: 'Informe o endereço do sistema, como api.loja.com.br.',
  headerName: 'Informe o nome do cabeçalho, como X-Api-Key.',
  secret:
    'Confira a chave ou senha: ela precisa ter pelo menos 4 caracteres, sem acentos nem quebras de linha.',
};

const flowNames = (body: Record<string, unknown>) =>
  Array.isArray(body.flows) ? body.flows.map(String).join(', ') : '';

export function credentialErrorText(
  code: string | undefined,
  body: Record<string, unknown> = {},
): string {
  switch (code) {
    case 'invalid_credential':
      return FIELD_TEXT[String(body.field)] ?? 'Confira os campos: algum valor é inválido.';
    case 'secret_required':
      return 'Informe a chave ou senha de novo.';
    case 'name_taken':
      return 'Já existe uma credencial com esse nome.';
    case 'too_many_credentials':
      return 'Limite de 50 credenciais atingido.';
    case 'credential_in_use':
      return `Esta credencial está em uso nestes fluxos: ${flowNames(body)}. Troque a credencial neles antes.`;
    case 'invalid_request':
      return 'Confira os campos: algum valor é inválido.';
    case 'forbidden':
      return 'Você não tem permissão para isso.';
    case 'not_found':
      return 'Credencial não encontrada.';
    default:
      return 'Não foi possível concluir. Tente de novo.';
  }
}

export const usesText = (n: number): string =>
  n === 0 ? 'Nenhum fluxo usa' : n === 1 ? 'Usada em 1 fluxo' : `Usada em ${n} fluxos`;
