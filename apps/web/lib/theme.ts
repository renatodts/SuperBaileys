// Which theme the panel shows on this device (109-theme-choice, AD-127). Pure, so the tests reach it.

export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_COOKIE = 'sb_theme';

/** The theme a cookie asks for; the system's when there is none or it says something else. */
export const pickTheme = (cookie: string | undefined): Theme =>
  cookie === 'light' || cookie === 'dark' ? cookie : 'system';

/** The choice in the text of `document.cookie`. */
export const readTheme = (cookies: string): Theme =>
  pickTheme(
    cookies
      .split(/;\s*/)
      .find((c) => c.startsWith(`${THEME_COOKIE}=`))
      ?.slice(THEME_COOKIE.length + 1),
  );

/** `document.cookie` text that keeps the choice on this device, or forgets it. */
export const themeCookie = (theme: Theme) =>
  theme === 'system'
    ? `${THEME_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`
    : `${THEME_COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;

/** `data-theme` of `<html>`; nothing for the system's, which `base.css` follows by itself. */
export const themeAttribute = (theme: Theme) => (theme === 'system' ? undefined : theme);
