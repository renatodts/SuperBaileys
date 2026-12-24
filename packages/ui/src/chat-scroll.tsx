'use client';

import {
  type ComponentPropsWithoutRef,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { followsAfter, isNewer, type ScrollPlace } from './chat-end';
import { useUiText } from './text';

export interface ChatScrollHandle {
  /** Goes to the end and follows again: call it when the person sends something. */
  toEnd: () => void;
  /** Runs a change that adds older messages on top; what is being read stays where it is. */
  hold: (change: () => void) => void;
  /** While following: something long arrived that is read from its start, so it lands there. */
  show: (el: HTMLElement) => void;
  /** Puts a message in the middle and stays there, unless that is already the end. */
  land: (el: HTMLElement) => void;
}

export interface ChatScrollProps extends ComponentPropsWithoutRef<'div'> {
  /** The scroller itself. */
  scrollerRef?: (el: HTMLDivElement | null) => void;
  chat?: RefObject<ChatScrollHandle | null>;
  /** Changes when a message arrives: its id, or how many there are. Not for events or older ones. */
  newest?: string | number | undefined;
  /** After the button went to the end: the cursor goes to the box. Never called for a finger. */
  onJump?: () => void;
  /**
   * There are newer messages than the ones here (123-inbox-search): the end of the list is not the end
   * of the chat, so it never follows, and the button asks for the latest ones instead of scrolling.
   */
  onLatest?: (() => void) | undefined;
}

/** A press this long before a message grows is what made it grow. */
const PRESS_MS = 400;

const placeOf = (el: HTMLElement): ScrollPlace => ({
  top: el.scrollTop,
  height: el.scrollHeight,
  view: el.clientHeight,
});

/**
 * The messages of a chat (113-chat-scroll, AD-133). Each child is a message. It follows new ones
 * while the person is at the end; once they scroll up it stays still and shows a button that goes
 * back to the end. Put it in a column with a height, with the box to type under it.
 * Styles: `@superbaileys/ui/chat-scroll.css`.
 */
export function ChatScroll({
  scrollerRef,
  chat,
  newest,
  onJump,
  onLatest,
  className,
  children,
  onScroll,
  onClickCapture,
  ...rest
}: ChatScrollProps) {
  const words = useUiText();
  const el = useRef<HTMLDivElement | null>(null);
  const partial = useRef(!!onLatest);
  partial.current = !!onLatest;
  const following = useRef(!onLatest);
  const lastTop = useRef(0);
  const older = useRef(false);
  const pressed = useRef<{ message: Element; at: number } | null>(null);
  const [away, setAway] = useState(!!onLatest);
  const [fresh, setFresh] = useState(false);

  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      el.current = node;
      scrollerRef?.(node);
    },
    [scrollerRef],
  );

  const follow = useCallback((atEnd: boolean) => {
    const on = atEnd && !partial.current;
    following.current = on;
    setAway(!on);
    if (on) setFresh(false);
  }, []);

  const scrollTo = useCallback((top: number) => {
    const node = el.current;
    if (!node) return;
    node.scrollTop = top;
    lastTop.current = node.scrollTop;
  }, []);

  /** What the person's own scroll says now; its event may come only after a message. */
  const look = useCallback(() => {
    const node = el.current;
    if (!node || node.clientHeight === 0) return;
    const place = placeOf(node);
    // a growth under the end moves nobody: only the top tells
    if (place.top === lastTop.current) return;
    follow(followsAfter(following.current, lastTop.current, place));
    lastTop.current = place.top;
  }, [follow]);

  const toEnd = useCallback(() => {
    pressed.current = null;
    follow(true);
    if (el.current) scrollTo(el.current.scrollHeight);
  }, [follow, scrollTo]);

  useImperativeHandle(
    chat,
    () => ({
      toEnd,
      hold: (change) => {
        const node = el.current;
        const bottom = node?.getBoundingClientRect().bottom ?? 0;
        // the last message in view: what sits on top of the list (a button, a day) may go away
        const read = [...(node?.children ?? [])].findLast(
          (c) => c.getBoundingClientRect().top < bottom,
        );
        const before = read?.getBoundingClientRect().top ?? 0;
        older.current = true;
        flushSync(change);
        older.current = false;
        if (node && read?.isConnected)
          scrollTo(node.scrollTop + read.getBoundingClientRect().top - before);
      },
      show: (target) => {
        const node = el.current;
        if (!node || !following.current || node.clientHeight === 0) return;
        const box = target.getBoundingClientRect();
        if (box.height <= node.clientHeight) toEnd();
        else {
          scrollTo(node.scrollTop + box.top - node.getBoundingClientRect().top);
          follow(followsAfter(false, 0, placeOf(node)));
        }
      },
      land: (target) => {
        const node = el.current;
        if (!node) return;
        const box = target.getBoundingClientRect();
        // one taller than the view is read from its start
        const over = Math.max(0, (node.clientHeight - box.height) / 2);
        pressed.current = null;
        scrollTo(node.scrollTop + box.top - node.getBoundingClientRect().top - over);
        follow(followsAfter(false, 0, placeOf(node)));
      },
    }),
    [toEnd, follow, scrollTo],
  );

  // Any growth (a message, a picture that loaded, a taller box under it) is seen before it is drawn.
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    let hidden = false;
    const sizes = new ResizeObserver((entries) => {
      if (node.clientHeight === 0) {
        hidden = true;
        return;
      }
      // shown again: back where the person left it
      if (hidden) scrollTo(following.current ? node.scrollHeight : lastTop.current);
      else look();
      hidden = false;
      const press = pressed.current;
      const opened =
        press &&
        performance.now() - press.at < PRESS_MS &&
        entries.some((e) => e.target === press.message);
      if (opened) {
        // the person opened it to read it: its end comes into view, but never past its start
        const box = press.message.getBoundingClientRect();
        const view = node.getBoundingClientRect();
        const by = Math.min(box.bottom - view.bottom, box.top - view.top);
        if (by > 0) scrollTo(node.scrollTop + by);
        follow(followsAfter(false, 0, placeOf(node)));
        return;
      }
      if (!following.current) {
        // what was over the end may be gone, with no scroll to tell
        if (followsAfter(false, 0, placeOf(node))) follow(true);
        return;
      }
      scrollTo(node.scrollHeight);
    });
    sizes.observe(node);
    for (const child of node.children) sizes.observe(child);
    const list = new MutationObserver((changes) => {
      for (const c of changes) {
        for (const n of c.removedNodes) if (n instanceof Element) sizes.unobserve(n);
        for (const n of c.addedNodes)
          if (n instanceof Element && n.parentNode === node) sizes.observe(n);
      }
    });
    list.observe(node, { childList: true });
    return () => {
      sizes.disconnect();
      list.disconnect();
    };
  }, [follow, scrollTo, look]);

  const seen = useRef(newest);
  // at once, so `hold` can tell that what came is older
  useLayoutEffect(() => {
    if (!older.current) look();
    if (!older.current && isNewer(seen.current, newest) && !following.current) setFresh(true);
    seen.current = newest;
  }, [newest, look]);

  return (
    <div className="chat-scroll">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the press is only noticed, never used */}
      <div
        // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, so the keyboard must reach it
        tabIndex={0}
        {...rest}
        ref={attach}
        className={`chat-scroll-view${className ? ` ${className}` : ''}`}
        onScroll={(e) => {
          if (e.target === e.currentTarget) look();
          onScroll?.(e);
        }}
        onClickCapture={(e) => {
          const message = [...e.currentTarget.children].find((c) => c.contains(e.target as Node));
          pressed.current = message ? { message, at: performance.now() } : null;
          onClickCapture?.(e);
        }}
      >
        {children}
      </div>
      {away && (
        <button
          type="button"
          className={`chat-scroll-end${fresh ? ' fresh' : ''}`}
          aria-label={fresh ? undefined : words.toLatest}
          title={fresh ? undefined : words.toLatest}
          onClick={() => {
            if (onLatest) onLatest();
            else toEnd();
            // the button goes away: the cursor goes on where the work does, with no phone keyboard
            if (onJump && !window.matchMedia('(pointer: coarse)').matches) onJump();
            else el.current?.focus({ preventScroll: true });
          }}
        >
          {fresh && words.newMessages}
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path
              d="M12 5v14m-6-6 6 6 6-6"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
    </div>
  );
}
