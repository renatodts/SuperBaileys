import { describe, expect, it } from 'vitest';
import { pickTheme, readTheme, THEMES, themeAttribute, themeCookie } from '../lib/theme.js';

describe('the theme of a device (109-theme-choice)', () => {
  it('follows the system without a cookie or with a value it does not know (4)', () => {
    for (const v of [undefined, '', 'system', 'Dark', 'dark"><script>'])
      expect(pickTheme(v)).toBe('system');
    expect(themeAttribute('system')).toBeUndefined();
  });
  it('reads back what it wrote, among other cookies (3)', () => {
    for (const t of THEMES) {
      const written = themeCookie(t).split(';')[0];
      expect(readTheme(`sb_lang=en; ${written}; x_sb_theme=light`)).toBe(t);
    }
  });
});
