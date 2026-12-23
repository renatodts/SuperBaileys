'use client';

import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { readTheme, type Theme, themeAttribute, themeCookie } from '../lib/theme';

const ThemeContext = createContext<{ theme: Theme; setTheme: (t: Theme) => void }>({
  theme: 'system',
  setTheme: () => {},
});

/** The theme of this device and how to change it (AD-127). */
export const useTheme = () => useContext(ThemeContext);

function paint(theme: Theme) {
  const root = document.documentElement;
  const value = themeAttribute(theme);
  if (root.dataset.theme === value) return;
  // all at once: buttons fade their background, and would lag behind the page
  root.classList.add('theme-change');
  if (value) root.dataset.theme = value;
  else delete root.dataset.theme;
  void getComputedStyle(root).color;
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-change')));
}

/** `initial` is what the server read from the cookie and already wrote on `<html>`. */
export function ThemeProvider({ initial, children }: { initial: Theme; children: ReactNode }) {
  const [theme, setState] = useState(initial);
  const setTheme = useCallback((t: Theme) => {
    document.cookie = themeCookie(t);
    paint(t);
    setState(t);
  }, []);
  useEffect(() => {
    const again = () => {
      const kept = readTheme(document.cookie);
      paint(kept);
      setState(kept);
    };
    // each visit renews the cookie: Safari keeps one written by a page for seven days only
    document.cookie = themeCookie(readTheme(document.cookie));
    // a page kept in memory (Back) or in another tab may be older than the choice
    window.addEventListener('pageshow', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('pageshow', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, []);
  return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>;
}
