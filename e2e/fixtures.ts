// Shared by the seed and the tests (10-chat-voice-deals S3).

export const E2E_EMAIL = 'ana@e2e.test';
export const E2E_PASSWORD = 'e2e-password-123';
/** An agency master (13-ai-agents): only masters see "Conexões de IA". */
export const E2E_MASTER_EMAIL = 'mara@e2e.test';
/** The instance's super-admin (18-ai-tools): Admin › IA. */
export const E2E_SUPER_EMAIL = 'sara@e2e.test';

/** Twelve custom fields: enough to overflow the contact panel (criterion 17). */
export const FIELD_LABELS = [
  'Aroma favorito',
  'Tipo preferido',
  'Canal de origem',
  'Data de aniversário',
  'Data da última compra',
  'Total já gasto',
  'Cidade',
  'CNPJ',
  'Bairro',
  'Indicado por',
  'Tamanho',
  'Observação fixa',
];

export interface Seeded {
  companyId: string;
  otherCompanyId: string;
  contactId: string;
  conversationId: string;
  secondConversationId: string;
  groupConversationId: string;
  historyConversationId: string;
  /** 27-audio-transcription */
  audioConversationId: string;
  /** 43-bot-typing: planned bot replies (waiting, typing) and one the bot stopped */
  simulatedConversationId: string;
  /** 32-chat-deals-ids: a contact the test gives 55 deals (52 open) */
  manyDealsContactId: string;
  manyDealsConversationId: string;
}

/** What run.mjs seeded, handed to the tests in `E2E_SEED`. */
export function seeded(): Seeded {
  const raw = process.env.E2E_SEED;
  if (!raw) throw new Error('E2E_SEED is missing: run the suite with `pnpm e2e`');
  return JSON.parse(raw) as Seeded;
}
