'use client';

import { createContext, useContext } from 'react';

/**
 * The few words the shared components say by themselves (65-i18n-web, AD-084). The app gives them
 * in the person's language with `UiTextProvider`; without one they are in English.
 */
export interface UiText {
  close: string;
  loading: string;
  /** The toasts, for a screen reader, and the button that closes one. */
  messages: string;
  closeMessage: string;
  /** Over the messages of a chat, for who scrolled up: to the end, and what arrived meanwhile. */
  toLatest: string;
  newMessages: string;
  remove: (label: string) => string;
  reorder: (name: string) => string;
  /** What a screen reader hears while a row of a `SortableList` moves with the keyboard. */
  picked: (name: string) => string;
  dropped: (name: string, at: number, count: number) => string;
  position: (at: number, count: number) => string;
  moveCanceled: string;
  listChanged: string;
  tour: {
    count: (at: number, count: number) => string;
    back: string;
    next: string;
    skip: string;
    done: string;
  };
}

const ENGLISH: UiText = {
  close: 'Close',
  loading: 'Loading…',
  messages: 'Messages',
  closeMessage: 'Close message',
  toLatest: 'Go to the latest message',
  newMessages: 'New messages',
  remove: (label) => `Remove ${label}`,
  reorder: (name) => `Reorder ${name}`,
  picked: (name) =>
    `Moving ${name}. Use the arrows to move and Space or Enter to drop. Esc cancels.`,
  dropped: (name, at, count) => `${name} dropped at position ${at} of ${count}.`,
  position: (at, count) => `Position ${at} of ${count}.`,
  moveCanceled: 'Move canceled.',
  listChanged: 'The list changed. Move canceled.',
  tour: {
    count: (at, count) => `${at} of ${count}`,
    back: 'Back',
    next: 'Next',
    skip: 'Skip',
    done: 'Done',
  },
};

const UiTextContext = createContext<UiText>(ENGLISH);

export const UiTextProvider = UiTextContext.Provider;
export const useUiText = (): UiText => useContext(UiTextContext);
