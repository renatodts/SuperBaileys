// Next puts the value in at build time; this package has no Node types
declare const process: { env: Record<string, string | undefined> };

/**
 * How long the skeletons of a new page or tab stay, even when the answer is already here (AD-119). Any
 * other skeleton leaves as soon as its answer comes. Only the browser tests build with another value, so
 * that they do not wait on every page.
 */
export const SKELETON_MIN_MS = Number(process.env.NEXT_PUBLIC_SKELETON_MIN_MS ?? 500);

/** From a new page or tab to its first skeleton; after it, what appears is of something else. */
const TO_FIRST_MS = { page: 1000, tab: 200 };
/** The skeletons of one update, or one that takes the place of another, appear together. */
const TOGETHER_MS = 50;

/** Which skeletons are held and since when; `SkeletonClock` is a class only to be tested alone. */
export class SkeletonClock {
  private readonly held = new Set<{ since: number }>();
  /** The last page or tab opened: until when its first skeleton may appear, and when it did. */
  private opened: { until: number; first: number | null } = { until: 0, first: null };
  /** The held skeleton that left last: what takes its place at once goes on with its time. */
  private gone: { at: number; since: number } | null = null;
  private last: { until: number; done: Promise<void> } | null = null;

  /** A page or a tab of the navigation opened; its skeletons have not appeared yet. */
  navigated(to: 'page' | 'tab'): void {
    this.opened = { until: performance.now() + TO_FIRST_MS[to], first: null };
    this.gone = null;
  }

  /** A skeleton appeared: `held` says if it stays for its time; call `left` when it leaves. */
  appeared(): { held: boolean; left: () => void } {
    const now = performance.now();
    if (this.opened.first === null && now <= this.opened.until) this.opened.first = now;
    const { first } = this.opened;
    const since =
      this.gone && now - this.gone.at <= TOGETHER_MS
        ? this.gone.since
        : first !== null && now - first <= TOGETHER_MS
          ? now
          : null;
    if (since === null) return { held: false, left: () => {} };
    const one = { since };
    this.held.add(one);
    return {
      held: true,
      left: () => {
        this.held.delete(one);
        this.gone = { at: performance.now(), since };
      },
    };
  }

  /**
   * Resolves when each held skeleton on screen has had its time; at once when there is none. Who asks
   * later never goes first, so an older answer cannot land on top of a newer one.
   */
  async settled(): Promise<void> {
    const until = Math.max(0, ...[...this.held].map((s) => s.since + SKELETON_MIN_MS));
    const now = performance.now();
    if (until > now && until > (this.last?.until ?? 0)) {
      const mine = {
        until,
        done: new Promise<void>((resolve) => setTimeout(resolve, until - now)),
      };
      this.last = mine;
      void mine.done.then(() => {
        if (this.last === mine) this.last = null;
      });
    }
    await this.last?.done;
  }
}

const clock = new SkeletonClock();
export const skeletonAppeared = () => clock.appeared();
/** Call it before the skeletons of the new page or tab appear, as in an insertion effect. */
export const skeletonsNavigated = (to: 'page' | 'tab') => clock.navigated(to);
/** For the one place that reads data: an answer waits here before it replaces a held skeleton. */
export const skeletonsSettled = () => clock.settled();
