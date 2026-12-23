'use client';

// The language of the page for the components (65-i18n-web, AD-084): the root layout decides it once
// and every screen reads it from here.

import { UiTextProvider } from '@superbaileys/ui';
import { createContext, Fragment, type ReactNode, useContext, useEffect, useMemo } from 'react';
import { type MessageKey, messageOf, type Translate, translator } from '../lib/i18n';
import { type Locale, localeCookie } from '../lib/i18n/locale';
import { formatMessage, type Values } from '../lib/i18n/message';

const LocaleContext = createContext<Locale>('en');

export function I18nProvider({
  locale,
  saved,
  children,
}: {
  locale: Locale;
  /** The signed-in person's choice; `undefined` when nobody is signed in, or it is unknown. */
  saved: Locale | null | undefined;
  children: ReactNode;
}) {
  // the browser remembers the choice for the pages shown before signing in (criterion 4)
  useEffect(() => {
    // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is missing in some browsers
    if (saved !== undefined) document.cookie = localeCookie(saved);
  }, [saved]);
  const tr = translator(locale);
  const ui = useMemo(
    () => ({
      close: tr('common.close'),
      loading: tr('common.loading'),
      remove: (label: string) => tr('ui.remove', { label }),
      reorder: (name: string) => tr('ui.reorder', { name }),
      picked: (name: string) => tr('ui.picked', { name }),
      dropped: (name: string, at: number, count: number) => tr('ui.dropped', { name, at, count }),
      position: (at: number, count: number) => tr('ui.position', { at, count }),
      moveCanceled: tr('ui.moveCanceled'),
      listChanged: tr('ui.listChanged'),
      tour: {
        count: (at: number, count: number) => tr('ui.tourCount', { at, count }),
        back: tr('ui.tourBack'),
        next: tr('ui.tourNext'),
        skip: tr('ui.tourSkip'),
        done: tr('ui.tourDone'),
      },
    }),
    [tr],
  );
  return (
    <LocaleContext.Provider value={locale}>
      <UiTextProvider value={ui}>{children}</UiTextProvider>
    </LocaleContext.Provider>
  );
}

/** The texts of the page's language: `tr('inbox.send')`. */
export const useT = (): Translate => translator(useContext(LocaleContext));

/**
 * A text with parts the screen wraps in an element: `<b>...</b>` in the catalog is drawn by the `b`
 * of `parts`. What a value holds is never read as a mark.
 */
export function rich(
  tr: Translate,
  key: MessageKey,
  values: Values,
  parts: Record<string, (children: ReactNode) => ReactNode>,
): ReactNode {
  const pieces = messageOf(tr.locale, key).split(/<(\w+)>(.*?)<\/\1>/);
  return pieces.map((piece, i) => {
    if (i % 3 === 1) return null;
    const text = formatMessage(piece, values);
    const wrap = i % 3 === 2 ? parts[pieces[i - 1] ?? ''] : undefined;
    // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text never move
    return <Fragment key={i}>{wrap ? wrap(text) : text}</Fragment>;
  });
}
