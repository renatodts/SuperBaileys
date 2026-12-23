'use client';

import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { useUiText } from './text';
import { type Box, placeTourCard, stepToShow } from './tour-place';

export interface TourStep {
  id: string;
  /** CSS selectors of what is lit, in order of preference: the first one on screen is used. */
  target: readonly string[];
  title: string;
  text: string;
}

export interface TourProps {
  steps: readonly TourStep[];
  /** The last step was finished, or the person left. */
  onClose: () => void;
}

/** Room between what is lit and the edge of the light. */
const PAD = 6;

function lit(step: TourStep): HTMLElement | null {
  for (const selector of step.target) {
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      const r = el.getBoundingClientRect();
      const seen = el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
      // a closed drawer is drawn beside the window
      if (seen && r.width > 0 && r.right > 0 && r.left < window.innerWidth) return el;
    }
  }
  return null;
}

/**
 * A tour of the real screen (95-ux-review criterion 16): the page darkens, the light goes to each
 * step's target and a card says what it is. A native modal dialog, so the page under it is inert and
 * no shortcut of it runs. A step whose target is not on screen is skipped, and all is measured again
 * while it is open. Styles: `@superbaileys/ui/tour.css`.
 */
export function Tour({ steps, onClose }: TourProps) {
  const words = useUiText().tour;
  const dialog = useRef<HTMLDialogElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();
  const [shown, setShown] = useState<string[]>([]);
  const [id, setId] = useState(steps[0]?.id ?? '');
  const [light, setLight] = useState<Box | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const latest = useRef({ steps, id, onClose });
  latest.current = { steps, id, onClose };

  const measure = useCallback(() => {
    const { steps: all, id: now, onClose: end } = latest.current;
    const ids = all.filter((s) => lit(s)).map((s) => s.id);
    setShown((old) => (old.join() === ids.join() ? old : ids));
    const to = stepToShow(
      all.map((s) => s.id),
      ids,
      now,
    );
    if (to === null) return end();
    if (to !== now) return setId(to);
    const step = all.find((s) => s.id === to);
    const r = step && lit(step)?.getBoundingClientRect();
    if (!r || !card.current) return;
    const left = Math.max(0, r.left - PAD);
    const top = Math.max(0, r.top - PAD);
    const box = {
      left,
      top,
      width: Math.min(window.innerWidth, r.right + PAD) - left,
      height: Math.min(window.innerHeight, r.bottom + PAD) - top,
    };
    const at = placeTourCard(
      box,
      { width: card.current.offsetWidth, height: card.current.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );
    const same = (a: object | null, b: object) => JSON.stringify(a) === JSON.stringify(b);
    setLight((old) => (same(old, box) ? old : box));
    const spot = { left: at.left, top: at.top };
    setPlace((old) => (same(old, spot) ? old : spot));
  }, []);

  // before the first measure: a closed dialog has no size and takes no focus
  useLayoutEffect(() => {
    const el = dialog.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el?.showModal();
    // the page goes on living under it: a banner appears, a list loads
    const timer = setInterval(measure, 250);
    window.addEventListener('resize', measure);
    return () => {
      clearInterval(timer);
      window.removeEventListener('resize', measure);
      el?.close();
      if (opener?.isConnected) opener.focus();
    };
  }, [measure]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs again for each step
  useLayoutEffect(() => {
    const step = latest.current.steps.find((s) => s.id === id);
    if (step) lit(step)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    measure();
    next.current?.focus({ preventScroll: true });
  }, [id, measure]);

  const at = shown.indexOf(id);
  const step = steps.find((s) => s.id === id);
  const last = at === shown.length - 1;
  const go = (by: number) => {
    const to = shown[at + by];
    if (to) setId(to);
    else if (by > 0) onClose();
  };
  if (!step) return null;

  return (
    <dialog
      ref={dialog}
      className="tour"
      aria-labelledby={titleId}
      aria-describedby={textId}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
        const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (by === undefined && e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        if (by === undefined) {
          if (!e.repeat) onClose();
          // an arrow never ends the tour: only the button does
        } else if (by < 0 || !last) go(by);
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {light && <div className="tour-light" style={light} aria-hidden="true" />}
      <div
        ref={card}
        className="tour-card"
        // drawn at once, so that it has a size and `Next` can take the focus; placed before the first paint
        style={place ?? { left: 0, top: 0 }}
      >
        {/* the region stays and its content changes: a new region is not read aloud */}
        <div aria-live="polite" aria-atomic="true">
          <div className="tour-words" key={id}>
            <h2 id={titleId}>{step.title}</h2>
            <p id={textId}>{step.text}</p>
            <span className="sr">{words.count(at + 1, shown.length)}</span>
          </div>
        </div>
        <div className="tour-dots" aria-hidden="true">
          {shown.map((s, i) => (
            <i key={s} className={i <= at ? 'on' : undefined} />
          ))}
        </div>
        <footer>
          <span className="tour-count" aria-hidden="true">
            {words.count(at + 1, shown.length)}
          </span>
          {!last && (
            <button type="button" className="link" onClick={onClose}>
              {words.skip}
            </button>
          )}
          <span className="tour-go">
            {at > 0 && (
              <button type="button" onClick={() => go(-1)}>
                {words.back}
              </button>
            )}
            <button type="button" className="primary" ref={next} onClick={() => go(1)}>
              {last ? words.done : words.next}
            </button>
          </span>
        </footer>
      </div>
    </dialog>
  );
}
