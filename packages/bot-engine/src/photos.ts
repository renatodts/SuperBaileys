// Which photos of a conversation the model sees (76-ai-vision criterion 4, AD-096). Pure: the
// caller reads the messages and the files.

/** Photos of one request: the lowest limit among the providers with a preset. */
export const PHOTOS_MAX = 3;
/** With no photo since the bot last answered, the newest one among this many messages goes. */
export const PHOTO_LOOK_BACK = 10;
export const PHOTO_MAX_AGE_MS = 24 * 3600_000;

export interface PhotoCandidate {
  id: string;
  from: 'customer' | 'bot' | 'other';
  /** A photo that was not deleted. */
  photo: boolean;
  at: Date;
}

/**
 * The photos of a context (oldest first) that go to the model: the newest ones the customer sent
 * since the bot last answered, or else only the last recent one ("how much is this?"). One a
 * person of the workspace already answered, or an old one, never goes.
 */
export function choosePhotos(
  context: readonly PhotoCandidate[],
  o: {
    now: Date;
    /** When a person of the workspace last wrote in the conversation. */
    personAt: Date | null;
  },
): string[] {
  const goes = (m: PhotoCandidate) =>
    m.photo &&
    m.from === 'customer' &&
    o.now.getTime() - m.at.getTime() <= PHOTO_MAX_AGE_MS &&
    (o.personAt === null || m.at > o.personAt);
  const answered = context.findLastIndex((m) => m.from === 'bot');
  const waiting = context.slice(answered + 1).filter(goes);
  const chosen =
    waiting.length > 0
      ? waiting.slice(-PHOTOS_MAX)
      : context.slice(-PHOTO_LOOK_BACK).filter(goes).slice(-1);
  return chosen.map((m) => m.id);
}
