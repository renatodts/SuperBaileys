// An agency's own domain in Team > Branding (52-agency-domains). Pure, so the tests reach it.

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

export const DOMAIN_STATUS: Record<DomainStatus, { label: string; tone: '' | 'warn' | 'neutral' }> =
  {
    pending: { label: 'Pendente', tone: 'neutral' },
    verified: { label: 'Verificado', tone: 'neutral' },
    active: { label: 'Certificado ativo', tone: '' },
    error: { label: 'Erro', tone: 'warn' },
  };

/** One line per problem, saying what to fix (criterion 16). */
export function domainProblemText(problem: string, found: string[] = []): string {
  switch (problem) {
    case 'lookup_failed':
      return 'Não conseguimos consultar o DNS agora. Vamos tentar de novo em instantes.';
    case 'taken':
      return 'Outra agência já usa este domínio. Peça ao administrador da instância para liberar.';
    case 'txt_missing':
      return 'Ainda não encontramos o registro TXT.';
    case 'txt_wrong':
      return 'O registro TXT existe, mas com outro valor. Copie o valor de novo.';
    case 'address_missing':
      return 'O domínio ainda não aponta para nenhum lugar. Crie o registro CNAME ou o A.';
    case 'address_elsewhere':
      return `O domínio aponta para outro endereço${found.length ? ` (${found.join(', ')})` : ''}. Troque pelo valor indicado e apague os registros antigos deste nome.`;
    case 'address_extra_v6':
      return 'Há um registro AAAA apontando para outro lugar. Apague o AAAA deste nome.';
    case 'address_proxied':
      return 'O proxy do Cloudflare está ligado neste nome. Deixe o registro como "Somente DNS" (nuvem cinza).';
    case 'certificate':
      return 'O endereço responde, mas ainda sem um certificado válido. Se continuar assim, fale com o administrador da instância.';
    case 'unreachable':
      return 'O endereço não respondeu por HTTPS. Se continuar assim, fale com o administrador da instância.';
    case 'other_site':
      return 'O endereço abre outro site, não o painel da sua agência. Confira para onde ele aponta.';
    default:
      return 'Algo deu errado com este domínio. Verifique de novo em alguns minutos.';
  }
}

/** What happens next, under the status of a domain being set up (criterion 15). */
export function domainNextStep(status: DomainStatus): string | null {
  if (status === 'pending') {
    return 'O DNS pode levar algumas horas para atualizar. Você pode fechar esta página, mas volte aqui depois para concluir.';
  }
  if (status === 'verified') {
    return 'O DNS está certo. Estamos ativando o HTTPS, o que costuma levar alguns minutos. Mantenha esta página aberta.';
  }
  return null;
}

const ROOT =
  /^[^.\s]+\.([a-z0-9-]+\.br|(com|co|net|org|gov|edu|gob|nom|ltd|plc|or|ne|ac)\.[a-z]{2}|[a-z]{2,})$/;

/** `agencia.com.br`, `agencia.com`, any name right under a `.br` category: the address of the agency's site, most likely (criterion 14). */
export const looksLikeRoot = (domain: string) => ROOT.test(domain.trim().toLowerCase());

/** The card keeps checking while something is not settled (criterion 15). */
export const needsCheck = (v: DomainView | null) =>
  !!v && (v.claim !== null || (v.live !== null && v.live.status !== 'active'));
