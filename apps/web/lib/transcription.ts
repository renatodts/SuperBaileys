// Audio transcription in the panel (27-audio-transcription): texts of the bubble states and of
// the api's refusals. Rules live in `@superbaileys/db` transcription.ts.

import type { Translate } from './i18n';

/** Why a transcript failed, as the bubble says it (criteria 5, 7-13, 16). */
export function transcriptReasonText(tr: Translate, reason: string | undefined): string {
  switch (reason) {
    case 'unsupported_format':
      return tr('transcription.audioFormatNotSupported');
    case 'audio_too_long':
      return tr('transcription.audioTooLongOver10Minutes');
    case 'audio_budget_exhausted':
      return tr('transcription.thisMonthsTranscriptionMinutesAreUsed');
    case 'transcription_off':
      return tr('transcription.transcriptionWasTurnedOff');
    case 'ai_off':
      return tr('transcription.contactOutOfAi');
    case 'empty_transcript':
      return tr('transcription.noSpeechWasFoundInThe');
    case 'stale':
      return tr('transcription.theTranscriptionTookTooLong');
    case 'ai_auth':
    case 'ai_key_unreadable':
      return tr('transcription.theAiConnectionRefusedTheKey');
    case 'ai_model_not_found':
      return tr('transcription.theTranscriptionModelWasntFoundIn');
    case 'ai_quota_exhausted':
      return tr('transcription.theProvidersFreeQuotaIsUsed');
    case 'ai_rate_limited':
      return tr('transcription.theProviderIsLimitingCallsTry');
    case 'ai_timeout':
      return tr('transcription.theProviderTookTooLongTo');
    case 'ai_unreachable':
      return tr('transcription.couldntReachTheProvider');
    case 'media_not_stored':
      return tr('transcription.theAudioFileIsntAvailable');
    default:
      return tr('transcription.theProviderRefusedTheAudio');
  }
}

/** Refusals of "Transcrever" and of the settings form (criteria 2, 23, 24). */
export function transcriptionErrorText(tr: Translate, code: string | undefined): string {
  switch (code) {
    case 'transcript_busy':
      return tr('transcription.thisAudioIsAlreadyBeingTranscribed');
    case 'transcript_done':
      return tr('transcription.thisAudioHasAlreadyBeenTranscribed');
    case 'transcription_off':
      return tr('transcription.audioTranscriptionIsOffForThis');
    case 'ai_off':
      return tr('transcription.contactOutOfAi');
    case 'not_audio':
      return tr('transcription.onlyAudioCanBeTranscribed');
    case 'media_not_stored':
      return tr('transcription.downloadTheAudioBeforeTranscribingIt');
    case 'audio_too_long':
      return tr('transcription.audioTooLongToTranscribeOver');
    case 'audio_budget_exhausted':
      return tr('transcription.thisMonthsTranscriptionMinutesAreUsed');
    case 'model_required':
      return tr('transcription.enterTheTranscriptionModel');
    case 'connection_required':
      return tr('transcription.chooseAnAiConnection');
    case 'connection_not_found':
      return tr('transcription.aiConnectionNotFound');
    case 'invalid_model':
      return tr('transcription.invalidModel');
    case 'forbidden':
      return tr('common.youDontHavePermissionToDo');
    case 'not_found':
      return tr('transcription.notFound');
    default:
      return tr('common.couldntFinishTryAgain');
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
