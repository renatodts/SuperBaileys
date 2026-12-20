// The voice-note recorder behind the composer's primary button (10-chat-voice-deals S1).
// Framework-free with injected browser parts, so the rules are tested (criteria 3a, 4, 5, 9, 9b).

import type { RecorderState } from './composer';

export interface RecorderLike {
  readonly state: string;
  readonly mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  start(): void;
  stop(): void;
}

export interface StreamLike {
  getTracks(): { stop(): void }[];
}

export interface VoiceDeps {
  /** Opens the microphone; rejects when refused or unavailable. */
  open(): Promise<StreamLike>;
  /** Wraps a stream in a recorder of the best supported type. */
  record(stream: StreamLike): RecorderLike;
  now(): number;
}

export const MIC_UNAVAILABLE = 'Microfone indisponível';

export const VOICE_TYPES = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4'];

/**
 * One recorder per composer. `start(target)` remembers the conversation the note belongs to;
 * `finish(true)` hands the blob to `onSend(blob, target)` exactly once; `finish(false)` and
 * `dispose()` send nothing. A stream that opens after a cancel or dispose is stopped at once.
 */
export class VoiceSession {
  state: RecorderState = 'idle';
  startedAt = 0;
  private recorder: RecorderLike | null = null;
  private stream: StreamLike | null = null;
  private chunks: Blob[] = [];
  private run = 0;
  private disposed = false;
  private finishRun: ((keep: boolean) => void) | null = null;

  constructor(
    private deps: VoiceDeps,
    private events: {
      onChange: (state: RecorderState) => void;
      onError: (text: string | null) => void;
      onSend: (blob: Blob, target: string) => void;
    },
  ) {}

  private set(state: RecorderState) {
    this.state = state;
    if (!this.disposed) this.events.onChange(state);
  }

  async start(target: string): Promise<void> {
    // a second press while the microphone opens or records does nothing (criterion 3a)
    if (this.state !== 'idle' || this.disposed) return;
    const run = ++this.run;
    this.events.onError(null);
    this.set('starting');
    let stream: StreamLike;
    try {
      stream = await this.deps.open();
    } catch {
      if (run === this.run && !this.disposed) {
        this.set('idle');
        this.events.onError(MIC_UNAVAILABLE);
      }
      return;
    }
    if (run !== this.run || this.disposed) {
      // cancelled or closed while the microphone was opening
      for (const t of stream.getTracks()) t.stop();
      return;
    }
    let r: RecorderLike;
    try {
      r = this.deps.record(stream);
    } catch {
      for (const t of stream.getTracks()) t.stop();
      this.set('idle');
      this.events.onError(MIC_UNAVAILABLE);
      return;
    }
    this.stream = stream;
    this.recorder = r;
    this.chunks = [];
    let send = false;
    const chunks = this.chunks;
    r.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    const finishRun = (keep: boolean) => {
      send = keep;
    };
    this.finishRun = finishRun;
    r.onstop = () => {
      const blob = new Blob(chunks, { type: r.mimeType || 'audio/webm' });
      const to = target;
      this.release();
      if (send && !this.disposed && blob.size > 0) this.events.onSend(blob, to);
    };
    r.start();
    this.startedAt = this.deps.now();
    this.set('recording');
  }

  /** Stops recording; sends the note only when `send` (criteria 4, 5). */
  finish(send: boolean): void {
    if (this.state === 'starting') {
      // nothing recorded yet: forget this run, its stream is stopped when it opens
      this.run++;
      this.set('idle');
      return;
    }
    if (this.state !== 'recording' || !this.recorder) return;
    this.finishRun?.(send);
    this.finishRun = null;
    if (this.recorder.state === 'recording') this.recorder.stop();
    else this.release();
  }

  /** The conversation closed: stop everything, send nothing (criterion 9). */
  dispose(): void {
    if (this.disposed) return;
    this.finishRun?.(false);
    this.disposed = true;
    this.run++;
    if (this.recorder?.state === 'recording') this.recorder.stop();
    this.release();
  }

  private release() {
    for (const t of this.stream?.getTracks() ?? []) t.stop();
    this.stream = null;
    this.recorder = null;
    this.finishRun = null;
    this.state = 'idle';
    if (!this.disposed) this.events.onChange('idle');
  }
}

/** The real browser parts. */
export function browserVoiceDeps(): VoiceDeps {
  return {
    async open() {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('unavailable');
      }
      return navigator.mediaDevices.getUserMedia({ audio: true });
    },
    record(stream) {
      const type = VOICE_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
      return new MediaRecorder(
        stream as MediaStream,
        type ? { mimeType: type } : undefined,
      ) as unknown as RecorderLike;
    },
    now: () => Date.now(),
  };
}
