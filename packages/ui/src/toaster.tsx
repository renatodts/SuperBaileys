'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useUiText } from './text';
import { createToasts, type Toast, type ToastAction, type ToastKind, toastTop } from './toast';

const toasts = createToasts();

/** Says what happened over the page, from anywhere in the browser; returns the toast's id. */
export const toast = {
  success: (text: string, action?: ToastAction) => toasts.add('success', text, action),
  warning: (text: string, action?: ToastAction) => toasts.add('warning', text, action),
  error: (text: string, action?: ToastAction) => toasts.add('error', text, action),
  dismiss: toasts.dismiss,
};

/**
 * A setter that says it in a toast: `say(text)` after an action, `say(null)` before the next one, which
 * closes only what this one said. An error or a warning leaves with the part of the screen it is about;
 * a success outlives it, because saving often closes the form.
 */
export function useToast(kind: ToastKind) {
  const last = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (kind !== 'success' && last.current !== null) toasts.dismiss(last.current);
    },
    [kind],
  );
  return useCallback(
    (text: string | null, action?: ToastAction) => {
      if (last.current !== null) toasts.dismiss(last.current);
      last.current = text ? toasts.add(kind, text, action) : null;
    },
    [kind],
  );
}

const NONE: Toast[] = [];
const UNREAD_KEY = 'ui.toasts';
/** A page that takes longer than this to load is about something else. */
const UNREAD_MS = 15_000;

/** The modal dialog in front, if any: everything outside it can be neither pressed nor heard. */
function front(): HTMLElement {
  return [...document.querySelectorAll<HTMLElement>('dialog:modal')].pop() ?? document.body;
}

export interface ToasterProps {
  /** Selectors of the headers the toasts stay under, of a dialog and of the page; the first one on screen counts. */
  headers?: string;
  /** Selector of the part of the page they are centred in, beside a side rail; without it, the window. */
  within?: string;
}

/**
 * Draws the toasts (104-toasts, AD-123); once, in the root layout. They live in one box in the top
 * layer (`popover`), which goes into the modal dialog in front and back to the page, so it is never
 * inert, hidden or removed with a dialog. Styles: `@superbaileys/ui/toast.css`.
 */
export function Toaster({ headers, within }: ToasterProps) {
  const words = useUiText();
  const [box, setBox] = useState<HTMLElement | null>(null);
  const list = useSyncExternalStore(toasts.subscribe, toasts.list, () => NONE);
  const before = useRef<HTMLElement | null>(null);
  const some = list.length > 0;

  useEffect(() => {
    const el = document.createElement('div');
    el.className = 'toasts';
    el.popover = 'manual';
    document.body.append(el);
    el.showPopover();
    setBox(el);
    try {
      const kept = JSON.parse(sessionStorage.getItem(UNREAD_KEY) ?? 'null');
      sessionStorage.removeItem(UNREAD_KEY);
      if (kept && Date.now() - kept.at < UNREAD_MS)
        for (const t of kept.list) toasts.add('success', t.text, undefined, Math.max(3000, t.left));
    } catch {
      // no storage: only the message is lost
    }
    const keep = () => {
      const unread = toasts.unread();
      try {
        if (unread.length)
          sessionStorage.setItem(UNREAD_KEY, JSON.stringify({ at: Date.now(), list: unread }));
      } catch {
        // as above
      }
    };
    const look = () => (document.hidden ? toasts.pause() : toasts.resume());
    window.addEventListener('pagehide', keep);
    document.addEventListener('visibilitychange', look);
    return () => {
      window.removeEventListener('pagehide', keep);
      document.removeEventListener('visibilitychange', look);
      el.remove();
    };
  }, []);

  // in front of everything while there is something to say
  useEffect(() => {
    if (!box || !some) return;
    const place = (again: boolean) => {
      const host = front();
      if (again || box.parentElement !== host || !box.matches(':popover-open')) {
        if (box.matches(':popover-open')) box.hidePopover();
        if (box.parentElement !== host) host.append(box);
        box.showPopover();
      }
      const shown = headers
        ? [...host.querySelectorAll(headers)]
            .map((el) => ({ el, rect: el.getBoundingClientRect() }))
            // not one that something else covers, as a panel over a conversation does
            .filter(({ el, rect }) => {
              const at = document
                .elementsFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
                .find((e) => !box.contains(e));
              return at !== undefined && el.contains(at);
            })
            .map(({ rect }) => rect)
        : [];
      box.style.top = `${toastTop(shown, window.innerHeight)}px`;
      const area =
        within && host === document.body
          ? document.querySelector(within)?.getBoundingClientRect()
          : undefined;
      box.style.left = area ? `${area.left}px` : '';
      box.style.width = area ? `${area.width}px` : '';
    };
    place(false);
    const watch = new MutationObserver((changes) =>
      place(changes.some((c) => c.type === 'attributes' && c.target instanceof HTMLDialogElement)),
    );
    watch.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open'],
    });
    const onResize = () => place(false);
    window.addEventListener('resize', onResize);
    return () => {
      watch.disconnect();
      window.removeEventListener('resize', onResize);
      // the pointer leaves with the last toast, and says nothing about it
      if (!document.hidden) toasts.resume();
    };
  }, [box, some, headers, within]);

  if (!box) return null;
  const errors = list.filter((t) => t.kind === 'error');
  const others = list.filter((t) => t.kind !== 'error');
  const close = (id: number) => {
    const inside = box.contains(document.activeElement);
    toasts.dismiss(id);
    toasts.resume();
    if (inside && before.current?.isConnected) before.current.focus();
  };
  const card = (t: Toast) => (
    <div
      key={t.id}
      className={`toast toast-${t.kind}${t.leaving ? ' toast-leaving' : ''}`}
      // its own movement is over: the box may change place without playing it again
      onAnimationEnd={(e) => e.currentTarget.classList.add('toast-still')}
    >
      <svg className="toast-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="9" />
        <path d={t.kind === 'success' ? 'm8 12.5 2.8 2.8L16 9.5' : 'M12 7.5v5.5M12 16.3v.1'} />
      </svg>
      <p>{t.text}</p>
      {t.action &&
        (t.action.href ? (
          <a className="toast-action" href={t.action.href}>
            {t.action.label}
          </a>
        ) : (
          <button
            type="button"
            className="toast-action"
            onClick={() => {
              t.action?.onPress?.();
              close(t.id);
            }}
          >
            {t.action.label}
          </button>
        ))}
      <button
        type="button"
        className="toast-close"
        aria-label={words.closeMessage}
        onClick={() => close(t.id)}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path
            d="M6 6l12 12M18 6L6 18"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  );
  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: it only watches the pointer and the focus of its buttons
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: named only while it is a region, with something in it
    <div
      className="toast-list"
      role={some ? 'region' : undefined}
      aria-label={some ? words.messages : undefined}
      onPointerEnter={toasts.pause}
      onPointerLeave={(e) => {
        if (!e.currentTarget.contains(document.activeElement)) toasts.resume();
      }}
      // a press never takes the focus from where the person types
      onMouseDown={(e) => e.preventDefault()}
      onFocus={(e) => {
        toasts.pause();
        const from = e.relatedTarget;
        if (from instanceof HTMLElement && !e.currentTarget.contains(from)) before.current = from;
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) toasts.resume();
      }}
      onKeyDown={(e) => {
        const at = [...e.currentTarget.querySelectorAll('.toast')].findIndex((c) =>
          c.contains(e.target as Node),
        );
        const shown = [...errors, ...others][at];
        if (e.key !== 'Escape' || !shown) return;
        // only the toast: not the dialog it is over
        e.preventDefault();
        e.stopPropagation();
        close(shown.id);
      }}
    >
      <div aria-live="assertive">{errors.map(card)}</div>
      <div aria-live="polite">{others.map(card)}</div>
    </div>,
    box,
  );
}
