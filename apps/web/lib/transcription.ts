// Audio transcription in the panel (27-audio-transcription): texts of the bubble states and of
// the api's refusals. Rules live in `@superbaileys/db` transcription.ts.

/** Why a transcript failed, as the bubble says it (criteria 5, 7-13, 16). */
export function transcriptReasonText(reason: string | undefined): string {
  switch (reason) {
    case 'unsupported_format':
      return 'Formato de áudio não suportado.';
    case 'audio_too_long':
      return 'Áudio longo demais (mais de 10 minutos ou 25 MB).';
    case 'audio_budget_exhausted':
      return 'O limite de minutos de transcrição deste mês acabou.';
    case 'transcription_off':
      return 'A transcrição foi desligada.';
    case 'empty_transcript':
      return 'Não foi encontrada fala no áudio.';
    case 'stale':
      return 'A transcrição demorou demais.';
    case 'ai_auth':
    case 'ai_key_unreadable':
      return 'A conexão de IA recusou a chave.';
    case 'ai_model_not_found':
      return 'O modelo de transcrição não foi encontrado nesta conexão.';
    case 'ai_quota_exhausted':
      return 'A cota gratuita do provedor acabou por hoje; tente amanhã.';
    case 'ai_rate_limited':
      return 'O provedor está limitando as chamadas; tente mais tarde.';
    case 'ai_timeout':
      return 'O provedor demorou demais para responder.';
    case 'ai_unreachable':
      return 'Não foi possível falar com o provedor.';
    case 'media_not_stored':
      return 'O arquivo do áudio não está disponível.';
    default:
      return 'O provedor recusou o áudio.';
  }
}

/** Refusals of "Transcrever" and of the settings form (criteria 2, 23, 24). */
export function transcriptionErrorText(code: string | undefined): string {
  switch (code) {
    case 'transcript_busy':
      return 'Este áudio já está sendo transcrito.';
    case 'transcript_done':
      return 'Este áudio já foi transcrito.';
    case 'transcription_off':
      return 'A transcrição de áudio está desligada para esta empresa.';
    case 'not_audio':
      return 'Só áudios podem ser transcritos.';
    case 'media_not_stored':
      return 'Baixe o áudio antes de transcrever.';
    case 'audio_too_long':
      return 'Áudio longo demais para transcrever (mais de 10 minutos ou 25 MB).';
    case 'audio_budget_exhausted':
      return 'O limite de minutos de transcrição deste mês acabou.';
    case 'model_required':
      return 'Informe o modelo de transcrição.';
    case 'connection_required':
      return 'Escolha uma conexão de IA.';
    case 'connection_not_found':
      return 'Conexão de IA não encontrada.';
    case 'invalid_model':
      return 'Modelo inválido.';
    case 'forbidden':
      return 'Você não tem permissão para isso.';
    case 'not_found':
      return 'Não encontrado.';
    default:
      return 'Não foi possível concluir. Tente de novo.';
  }
}

/** "12 de 300 min" (criterion 25): minutes rounded up, so a started minute shows. */
export function minutesUsed(seconds: number): number {
  return Math.ceil(Math.max(0, seconds) / 60);
}

/**
 * The model the form suggests for a connection's preset (criterion 1). Admins do not see a
 * connection's default model (13-ai-agents criterion 9), and that one is a chat model anyway.
 */
export function suggestedModel(preset: string): string {
  switch (preset) {
    case 'openai':
      return 'gpt-transcribe';
    case 'groq':
      return 'whisper-large-v3-turbo';
    case 'mistral':
      return 'voxtral-mini-latest';
    case 'cloudflare':
      return '@cf/openai/whisper-large-v3-turbo';
    default:
      return '';
  }
}

/** Presets whose OpenAI compatibility has no `/audio/transcriptions` (plan External behavior). */
export function servesTranscription(preset: string): boolean {
  return !['anthropic', 'gemini', 'openrouter', 'ollama'].includes(preset);
}
