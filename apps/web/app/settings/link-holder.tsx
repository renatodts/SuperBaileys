'use client';

import { createContext, type ReactNode, useContext, useState } from 'react';

export interface OneTimeLink {
  url: string;
  /** Whom it is for. */
  title?: string;
  note: string;
  /** The same link on the workspace's own domain. */
  alt: string | null;
}

type Held = readonly [OneTimeLink | null, (link: OneTimeLink | null) => void];
const LinkContext = createContext<Held>([null, () => undefined]);

/**
 * Keeps a link that is shown only once until the person closes it, in memory alone: the categories
 * change under it without a page load.
 */
export function LinkHolder({ children }: { children: ReactNode }) {
  return (
    <LinkContext.Provider value={useState<OneTimeLink | null>(null)}>
      {children}
    </LinkContext.Provider>
  );
}

export const useHeldLink = () => useContext(LinkContext);
