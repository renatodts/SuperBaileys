// Next puts the value in at build time; this package has no Node types
declare const process: { env: Record<string, string | undefined> };

/**
 * How long a skeleton stays once it appears, even when the answer is already here (AD-119). Only the
 * browser tests build with another value, so that they do not wait a second on every screen.
 */
export const SKELETON_MIN_MS = Number(process.env.NEXT_PUBLIC_SKELETON_MIN_MS ?? 1000);

/** Which skeletons are on screen and since when; `SkeletonClock` is a class only to be tested alone. */
export class SkeletonClock {
  private readonly shown = new Set<{ since: number }>();
  private last: { until: number; done: Promise<void> } | null = null;

  /** A skeleton appeared; call what it returns when it leaves. */
  appeared(): () => void {
    const one = { since: performance.now() };
    this.shown.add(one);
    return () => this.shown.delete(one);
  }

  /**
   * Resolves when each skeleton on screen now has had its time; at once when there is none. Who asks
   * later never goes first, so an older answer cannot land on top of a newer one.
   */
  async settled(): Promise<void> {
    const until = Math.max(0, ...[...this.shown].map((s) => s.since + SKELETON_MIN_MS));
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
/** For the one place that reads data: an answer waits here before it replaces a skeleton. */
export const skeletonsSettled = () => clock.settled();
