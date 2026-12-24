'use client';

// Tooltips with keycaps and the "Keyboard shortcuts" dialog (17-chat-focus-keys). The keys come
// from `lib/shortcuts.ts`; how to use these is in `.specs/ui-guidelines.md`.

import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  formatKeys,
  groupLabels,
  isMacPlatform,
  type Place,
  SHORTCUT_GROUPS,
  type ShortcutId,
  type ShortcutScope,
  shortcutLabels,
  shortcutsOf,
} from '../lib/shortcuts';
import { useT } from './i18n';
import { Modal } from './ui';

const HOVER_DELAY_MS = 400;

/** Whether this device is a Mac (or iPad / iPhone with a keyboard), for ⌥ instead of Alt. */
export function useMac(): boolean {
  const [mac, setMac] = useState(false);
  useEffect(() => {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    setMac(isMacPlatform(nav.userAgentData?.platform || nav.platform || nav.userAgent));
  }, []);
  return mac;
}

export function Keycaps({ id, mac }: { id: ShortcutId; mac: boolean }) {
  return (
    <span className="keycaps">
      {formatKeys(id, mac).map((k) => (
        <kbd key={k}>{k}</kbd>
      ))}
    </span>
  );
}

/**
 * A tooltip with the action's label and its keycaps (criteria 10, 12): after 400 ms of hover with a
 * mouse or pen, at once on keyboard focus, never on a tap; hidden on leave, blur or Esc. Drawn in
 * the top layer (popover) so the composer's scroll box never cuts it. The wrapped control keeps its
 * own accessible name and carries `aria-keyshortcuts` itself.
 */
export function Tip({
  label,
  shortcut,
  off = false,
  children,
}: {
  label: string;
  shortcut?: ShortcutId | undefined;
  /** Shows no tooltip; kept around the control so it is not remounted (focus stays). */
  off?: boolean;
  children: ReactNode;
}) {
  const mac = useMac();
  const wrap = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tipId = useId();

  function place() {
    const el = tip.current;
    const anchor = wrap.current?.firstElementChild ?? wrap.current;
    if (!el || !anchor) return;
    const r = anchor.getBoundingClientRect();
    const t = el.getBoundingClientRect();
    const left = Math.min(
      Math.max(8, r.left + r.width / 2 - t.width / 2),
      window.innerWidth - t.width - 8,
    );
    const above = r.top - t.height - 8;
    el.style.left = `${left}px`;
    el.style.top = `${above >= 8 ? above : r.bottom + 8}px`;
  }

  function show() {
    const el = tip.current;
    if (off || !el?.isConnected) return;
    try {
      if (!el.matches(':popover-open')) el.showPopover();
    } catch {
      return; // no Popover API: the control still has its accessible name
    }
    place();
  }

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const el = tip.current;
    try {
      if (el?.matches(':popover-open')) el.hidePopover();
    } catch {
      // nothing shown
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      hide();
    };
  }, [hide]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only watches hover and focus of the control it wraps; the control stays the interactive element
    <span
      ref={wrap}
      className="tip-anchor"
      onPointerEnter={(e) => {
        if (e.pointerType === 'touch') return;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(show, HOVER_DELAY_MS);
      }}
      onPointerLeave={() => {
        if (!wrap.current?.contains(document.activeElement)) hide();
        else if (timer.current) clearTimeout(timer.current);
      }}
      onPointerDown={hide}
      onFocus={(e) => {
        if (e.target instanceof Element && e.target.matches(':focus-visible')) show();
      }}
      onBlur={(e) => {
        if (!wrap.current?.contains(e.relatedTarget as Node | null)) hide();
      }}
    >
      {children}
      <span ref={tip} id={tipId} popover="manual" role="tooltip" className="tip">
        <span>{label}</span>
        {shortcut && <Keycaps id={shortcut} mac={mac} />}
      </span>
    </span>
  );
}

/** The list of the screen's shortcuts (criterion 15), grouped, read from the registry. */
export function ShortcutsDialog({
  scope = 'inbox',
  onClose,
}: {
  scope?: ShortcutScope;
  onClose: () => void;
}) {
  const tr = useT();
  const mac = useMac();
  const listed = shortcutsOf(scope);
  // the editor has too many for one column
  const long = scope === 'editor';
  return (
    <Modal label={tr('shell.keyboardShortcuts')} size={long ? 'wide' : 'normal'} onClose={onClose}>
      <div className={long ? 'shortcuts long' : 'shortcuts'}>
        <strong>{tr('shell.keyboardShortcuts')}</strong>
        {SHORTCUT_GROUPS.filter((g) => listed.some((s) => s.group === g)).map((g) => (
          <section key={g} aria-label={groupLabels(tr)[g]}>
            <h3>{groupLabels(tr)[g]}</h3>
            <dl>
              {listed
                .filter((s) => s.group === g)
                .map((s) => (
                  <div key={s.id}>
                    <dt>{shortcutLabels(tr)[s.id]}</dt>
                    <dd>
                      <Keycaps id={s.id} mac={mac} />
                    </dd>
                  </div>
                ))}
            </dl>
          </section>
        ))}
        <button type="button" onClick={onClose}>
          {tr('common.close')}
        </button>
      </div>
    </Modal>
  );
}

/** Where focus is, for `shortcutAllowed` and `mayRefocus` (criteria 5a, 18). */
export function placeOf(el: Element | null): Place {
  if (!el || el === document.body || el === document.documentElement) return 'body';
  if (el.closest('dialog[open]')) return 'other';
  if (el.matches('.composer textarea')) return 'box';
  if (el.closest('.composer')) return 'composer';
  if (el.matches('.inbox-search input')) return 'search';
  const field = el.matches('input, select, textarea, [contenteditable="true"]');
  if (el.closest('.inbox > .list')) return field ? 'other' : 'list';
  // the conversation's own section or its messages, when nothing inside them has focus
  if (el.matches('.chat, .chat .chat-scroll-view')) return 'body';
  if (el.closest('.chat .chat-scroll')) return field ? 'other' : 'timeline';
  return 'other';
}

/** Whether a modal dialog is open (criterion 19). */
export function dialogOpen(): boolean {
  return !!document.querySelector('dialog[open]');
}
