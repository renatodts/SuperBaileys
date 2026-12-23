# Choose the theme in the menu under the person's name

## Problem

The panel always follows the light or dark theme of the system, and nothing in it changes that. Renato asked on 2026-12-23
where to change it, and said yes to choosing System, Light or Dark, with icons, in the menu under his name (bottom left).

There is no such menu today: the name is a link to My profile, with a sign-out icon beside it. When this ships, the
name opens a menu with My profile, the three themes and Sign out, on a computer and on a phone.

## Must never

| Must never                                            | Mechanism                                                                                                                                         | Criterion |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A page flashes the other theme while it loads         | the server writes the choice on `<html>` from a cookie; no script applies it                                                                      | 3         |
| A cookie value from outside reaches the page as it is | only `light` and `dark` are accepted; anything else means System                                                                                  | 4         |
| A part of the screen stays in the other theme         | every colour is a `light-dark()` token, or the same in both themes; nothing reads `prefers-color-scheme`, so `color-scheme` on `<html>` rules all | 2         |
| Signing out or the profile can no longer be found     | both are in the same menu, one press away, at every width                                                                                         | 1         |

## Shape

1. `apps/web/lib/theme.ts` (new, pure): `THEMES`, `pickTheme(cookie)`, `themeCookie(theme)`, as `lib/i18n/locale.ts` does.
2. `app/layout.tsx` writes `data-theme` on `<html>` for Light and Dark, nothing for System; `base.css` turns it into `color-scheme`.
3. `Menu` (`packages/ui`): an item may be a link (`href`), one of several choices (`chosen`, a `menuitemradio` with a tick), and
   belong to a named `group`, drawn with its heading and a line before and after.
4. `TopBar` (`app/chrome.tsx`): the account button is a `Menu`. The loose sign-out icon goes away.

## Landing

| One-way door | Literal shape                                         | Alternative rejected                                                                             |
| ------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| none         | cookie `sb_theme` = `light` or `dark`, absent: System | a column in `users`: a screen's brightness belongs to the device, and the login page has no user |

## Criteria

1. The name (the picture alone at 1060 px or less) SHALL open a menu with My profile, a group Theme with System, Light and Dark, each
   with its icon, and Sign out. My profile stays a link (a new tab works) and is marked while the profile is open.
2. Picking a theme SHALL change the whole page at once, without a reload, and mark that choice in the menu.
3. The choice SHALL hold after a reload, on every page of that address and on the login page, from the first paint, for a year. Each visit renews the cookie:
   Safari keeps one written by a page for seven days, as it already does with the language.
4. System, no cookie or an unknown value SHALL follow the system, also when it changes while the page is open.
5. The menu SHALL work with the keyboard: arrows, Home, End, Enter, Space (on the link too), Esc; the marked choice is said by a screen reader.
6. The tour SHALL still point at the person's name.
7. A page kept in memory (Back) or in another tab SHALL take the current choice when it is shown again.

## Side effects

| Item              | Applies? | Where                                                       |
| ----------------- | -------- | ----------------------------------------------------------- |
| Screen or control | yes      | criteria 1 to 5, both sizes, visual review by a fresh agent |
| Copy              | yes      | keys in both catalogs; the tour's step and the user guide   |
| Docs              | yes      | user guide, `packages/ui/AGENTS.md`, `docs/patterns/web.md` |
| Decisions         | yes      | AD-127                                                      |
| all others        | no       | no api, table, queue, env var, contact data or log          |

**Plan break:** 8 failures found, 7 fixed in the plan (old `.account button` and `.topbar a` rules hitting the menu, pages kept in memory, tour
target, source of the ticked choice, accessible name, drag on the open menu, short windows). Safari's seven days: kept as the language's cookie,
renewed at each visit; the cost of losing it is one more pick, less than a route for it.

**Side effects check:** Screen or control, Copy, Docs, Decisions - colours of buttons lagged behind the page on a change, fixed.

**Docs check:** user guide, `apps/web/AGENTS.md`, `packages/ui/AGENTS.md`, web patterns, ui-guidelines, decisions - the menu and the theme added.

**Approval:** Approved by proxy under Renato's standing authorization of 2026-12-20, with conditions, all met: five rows and no description,
Sign out last and not red, the choice per device.

## Out of scope

A theme chosen by the agency's brand; the same choice on all of a person's devices.
