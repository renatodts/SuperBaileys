// Connection presets (13-ai-agents door 3). Data, not code paths: each is an OpenAI-compatible
// base URL plus the few ways a provider differs. Evidence for each row: the plan's External
// behavior table.

export type PresetId =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'openrouter'
  | 'groq'
  | 'mistral'
  | 'litellm'
  | 'ollama'
  | 'custom';

export interface Preset {
  id: PresetId;
  label: string;
  /** Filled into the form; editable. Empty for "Personalizado". */
  baseUrl: string;
  /** Request field for the reply's token cap. */
  maxTokensParam: 'max_tokens' | 'max_completion_tokens';
  /** Highest temperature the provider accepts; a higher draft value is capped. */
  temperatureMax: number;
  /** Extra headers besides `Authorization: Bearer <key>`; `{key}` is replaced by the key. */
  keyHeaders?: Record<string, string>;
  /**
   * Whether `/audio/transcriptions` gets `response_format=json` (default true). Mistral does not
   * document the field, so its preset leaves it out (39-mistral-preset, AD-055).
   */
  transcribeResponseFormat?: boolean;
  /**
   * Audio is converted to this format before `/audio/transcriptions` (AD-056): Mistral refused a
   * real WhatsApp voice note (Ogg/Opus) and documents only MP3 and WAV by name.
   */
  transcribeAs?: 'mp3';
}

export const PRESETS: readonly Preset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    maxTokensParam: 'max_completion_tokens',
    temperatureMax: 2,
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    maxTokensParam: 'max_tokens',
    temperatureMax: 1,
    keyHeaders: { 'x-api-key': '{key}', 'anthropic-version': '2023-06-01' },
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    maxTokensParam: 'max_tokens',
    temperatureMax: 2,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    maxTokensParam: 'max_tokens',
    temperatureMax: 2,
  },
  {
    id: 'groq',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    maxTokensParam: 'max_tokens',
    temperatureMax: 2,
  },
  {
    id: 'mistral',
    label: 'Mistral AI',
    baseUrl: 'https://api.mistral.ai/v1',
    maxTokensParam: 'max_tokens',
    // Mistral recommends 0 to 0.7 and documents no maximum: cap conservatively
    temperatureMax: 1,
    transcribeResponseFormat: false,
    transcribeAs: 'mp3',
  },
  {
    id: 'litellm',
    label: 'LiteLLM',
    baseUrl: 'http://litellm:4000/v1',
    maxTokensParam: 'max_tokens',
    temperatureMax: 2,
  },
  {
    id: 'ollama',
    label: 'Ollama',
    baseUrl: 'http://ollama:11434/v1',
    maxTokensParam: 'max_tokens',
    temperatureMax: 2,
  },
  {
    id: 'custom',
    label: 'Personalizado (compatível com OpenAI)',
    baseUrl: '',
    maxTokensParam: 'max_tokens',
    temperatureMax: 2,
  },
];

export const PRESET_IDS = PRESETS.map((p) => p.id) as [PresetId, ...PresetId[]];

export function presetOf(id: string): Preset {
  return PRESETS.find((p) => p.id === id) ?? (PRESETS.at(-1) as Preset);
}

/** What a call needs from a stored connection, its key decrypted. */
export interface Connection {
  preset: PresetId | string;
  /** Normalized by `normalizeBaseUrl`, no trailing slash. */
  baseUrl: string;
  /** Null for a keyless server (LiteLLM without auth, Ollama). */
  apiKey: string | null;
}
