'use client';

import { type ReactNode, useEffect, useRef } from 'react';

export interface SectionNavItem {
  id: string;
  label: string;
  href: string;
}

export interface SectionNavProps {
  /** Accessible name of the navigation (the area's name). */
  label: string;
  items: readonly SectionNavItem[];
  current: string;
  /** The page content beside (wide screens) or below (phones) the list. */
  children: ReactNode;
}

/**
 * The sections of an area (38-base-components, AD-055): a list beside the content above 820 px,
 * one row that scrolls sideways at 820 px or less with the current item in view.
 * Styles: `@superbaileys/ui/section-nav.css`.
 */
export function SectionNav({ label, items, current, children }: SectionNavProps) {
  const navRef = useRef<HTMLElement>(null);
  // Bring the current item into view inside the row only: never scroll the page (criterion 11).
  useEffect(() => {
    const nav = navRef.current;
    const el = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !el || nav.scrollWidth <= nav.clientWidth) return;
    // the nav is positioned, so it is the item's offset parent
    nav.scrollLeft = el.offsetLeft - (nav.clientWidth - el.offsetWidth) / 2;
  }, []);
  return (
    <div className="section-layout">
      <nav className="section-nav" aria-label={label} ref={navRef}>
        {items.map((t) => (
          <a key={t.id} href={t.href} aria-current={t.id === current ? 'page' : undefined}>
            {t.label}
          </a>
        ))}
      </nav>
      <div className="section-body">{children}</div>
    </div>
  );
}
