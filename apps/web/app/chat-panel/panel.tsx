'use client';

import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { DOCKED_MEDIA, PANEL_TABS, type PanelTab } from '../../lib/chat-panel';
import { useT } from '../i18n';
import { dialogOpen } from '../keys';
import { Icon } from '../visual';

/** Whether the panel is beside the messages instead of over them. False on the server. */
export function useDocked() {
  const [docked, setDocked] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(DOCKED_MEDIA).matches,
  );
  useEffect(() => {
    const query = window.matchMedia(DOCKED_MEDIA);
    const sync = () => setDocked(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);
  return docked;
}

/**
 * The panel of a conversation, Contact and Sales (88-chat-sales-panel S2, AD-108): beside the messages
 * on a wide screen, over them on a narrower one, the whole screen on a phone. Both tabs stay mounted, so
 * nothing typed in one is lost by looking at the other.
 */
export function ChatPanel({
  tab,
  onTab,
  onClose,
  docked,
  focusFirst,
  contact,
  sales,
}: {
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  /** `inside`: the focus was in the panel, or under it, and has to go somewhere. */
  onClose: (inside: boolean) => void;
  docked: boolean;
  /** Opened by the person over what they were looking at: the focus goes in. */
  focusFirst: boolean;
  contact: ReactNode;
  sales: ReactNode;
}) {
  const tr = useT();
  const id = useId();
  const box = useRef<HTMLElement | null>(null);
  const tabs = useRef<HTMLDivElement | null>(null);
  const names: Record<PanelTab, string> = {
    contact: tr('common.contact'),
    sales: tr('sales.sales'),
  };
  const content: Record<PanelTab, ReactNode> = { contact, sales };

  const enter = useRef(focusFirst);
  useEffect(() => {
    if (enter.current) tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, []);

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      // a menu, a list, a recording or a reply that took it keeps it, and so does an open dialog
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || dialogOpen()) return;
      const inside = !!box.current?.contains(document.activeElement);
      if (docked && !inside) return;
      close.current(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [docked]);

  function onArrows(e: KeyboardEvent) {
    const at = PANEL_TABS.indexOf(tab);
    const n = PANEL_TABS.length;
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1 + n, Home: 0, End: n - 1 }[e.key];
    const next = to === undefined ? undefined : PANEL_TABS[to % n];
    if (!next) return;
    e.preventDefault();
    onTab(next);
    document.getElementById(`${id}-${next}`)?.focus();
  }

  return (
    <aside ref={box} className="chat-panel" aria-label={names[tab]}>
      <header>
        <div
          ref={tabs}
          role="tablist"
          aria-label={tr('chatPanel.tabs')}
          className="chat-panel-tabs"
        >
          {PANEL_TABS.map((t) => (
            <button
              key={t}
              id={`${id}-${t}`}
              type="button"
              role="tab"
              aria-selected={t === tab}
              aria-controls={`${id}-${t}-panel`}
              tabIndex={t === tab ? 0 : -1}
              onClick={() => onTab(t)}
              onKeyDown={onArrows}
            >
              {names[t]}
            </button>
          ))}
        </div>
        <button type="button" className="icon-button" onClick={() => onClose(true)}>
          <Icon name="close" size={18} />
          <span className="sr">{tr('common.close')}</span>
        </button>
      </header>
      {PANEL_TABS.map((t) => (
        <div
          key={t}
          id={`${id}-${t}-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-${t}`}
          hidden={t !== tab}
          className={`chat-panel-body chat-panel-${t}`}
        >
          {content[t]}
        </div>
      ))}
    </aside>
  );
}
