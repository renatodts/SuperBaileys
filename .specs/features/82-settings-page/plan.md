# One Settings page

**Approved**: the screens by Renato himself, 2026-12-22 20:47 UTC ("It is PERFECT! Now you understood the soul of the business", translated). The plan's details: approved by proxy under Renato's standing authorization of 2026-12-20 (product-owner sub-agent), with nine conditions, all written into the criteria below
**Break the plan:** one round - critical: 1, high: 6; all settled below. Critical: an invitation of a master had no way to be cancelled (12). High: the inventory of actions was promised and missing (section Inventory); a reload could go back to another company (6); People could open on an archived company, and finding where somebody works became guesswork (8, "All companies"); a master who drops their own role stayed on a dead page (8); the brand's preview and reset on two requests (15)
**Side effects check:** every row below walked against the diff; the api gained one read-only field (`inherited.logoUrl` of the branding settings, for the preview).
**Docs check:** user guide, self-hosting guide, architecture, decisions index, STATE, ui-guidelines and the `AGENTS.md` of web and e2e updated; README does not name these pages; `pnpm docs:check` passes.
**Review:** at 49e9e4e, approved with fixes - high 1, medium 6, low 4; `review.md`.
**Fix pass:** all eleven fixed. 1: the row no longer shrinks when pressed, with a test on the row. 2: a failed list says so and tries again. 3: categories change without a page load and the one-time link stays. 4: no company outside the categories of a company. 5: an "Add" button. 6: names with the e-mail. 7: the api sends the agency's logo address. 8: the address has the tab and the company from the start, and the menu carries the company. 9: the panel closes with who leaves the list. 10: focus goes to the way back and to the row. 11: tests of masters, of a failed list and of the kept link; the reset's partial failure and the drag stay without one.

## Problem

What a person configures is split between two pages, Team (seven tabs) and Admin (four), beside My
profile. Each has its own company picker inside some tabs, tables with up to six columns and the
same buttons on every row. Renato, 2026-12-22: "the experience of the admin page with the team page
is not good. Unify everything in one settings page, with a side submenu (or a drawer on the phone),
with options thought out for better understanding and experience. Confirm mockups with me first."
He refused a first proposal ("confusing, too much information; maybe separate by categories and
have tabs inside") and approved the second in full, the one this plan builds.

When this ships there is one "Settings" item in the main navigation, six categories, tabs inside
each, and only the essential on each screen.

## Must never

| Must never                                                                   | Mechanism                                                                                                                                                              | Criterion |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| Somebody sees a category that is not theirs                                  | `settingsSections(me)` is the one list for the menu and for the page's guard; the api refuses on its own, unchanged                                                    | 1, 2, 3   |
| An action that exists today is lost in the move                              | the section Inventory, one row per action                                                                                                                              | 8 to 17   |
| A link that people saved, or that a text of the product sends, stops working | `/team`, `/admin` and `/profile` stay as routes that redirect, keeping `tab` and `company`                                                                             | 4         |
| A person changes one company thinking it is another                          | one picker at the top of the category, its choice written in the address; every tab reads it; an open panel or dialog closes when it changes; late answers are dropped | 6         |
| One tap removes access                                                       | removing somebody, a master or a company still asks first                                                                                                              | 8, 11, 12 |

## External behavior

None: no third party is touched.

## Shape

Reuses the api as it is (no route, table or permission changes), the components of
`@superbaileys/ui` (`Drawer`, `SidePanel`, `Modal`, `Card`, `Switch`) and the forms that exist. The
rules (who sees what, where an old address goes, who a company's list shows) are pure functions in
`apps/web/lib/settings.ts`, which vitest reaches.

1. `/settings/<section>?tab=<tab>&company=<id>` -> `app/settings/[section]/page.tsx` (new): reads the
   session, asks `settingsSections(me)`; a section that is not the person's goes to `/`, an unknown
   one to `/settings`.
2. `app/settings/settings.tsx` (new): the submenu, the phone trigger with its `Drawer`, the title,
   the company picker, the tab row and the tab's primary action.
3. One file per category (new, most code moved with `git mv` from `app/team`, `app/admin`,
   `app/profile`): each tab gets the company it works in instead of having its own picker.
4. `app/team`, `app/admin`, `app/profile` (exist) become redirects through `legacySettings()`.

```mermaid
flowchart LR
  O["/team, /admin, /profile"] -->|4| R[legacySettings]
  R --> P["/settings/section?tab"]
  N[main navigation] --> S["/settings"] --> P
  P -->|1| G[settingsSections: is it theirs?]
  G -->|2| V[submenu, picker, tabs] -->|3| T[the tab]
```

**Changes underneath**

| Front       | What changes                                                                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| domain      | the navigation items `team` and `admin` become `settings`                                                                                                                 |
| stored data | nothing; the remembered company (`lib/company-choice.ts`) is the same key                                                                                                 |
| readers     | links in the message box, the bot builder, Numbers, the empty state "No active company", the home redirect of a super-admin                                               |
| shared code | `AuditList` shows what happened first, then when (its only callers are these pages); `levelLayout` goes away with its only two callers; `NavItem` (callers: `chrome.tsx`) |

Data: none - screens only. States: none - nothing moves through states.

## Surface

| Route                 | In               | Out                   | Status   | Who                                      |
| --------------------- | ---------------- | --------------------- | -------- | ---------------------------------------- |
| `/settings`           | none             | the first useful page | redirect | signed in                                |
| `/settings/<section>` | `tab`, `company` | the category          | 200      | the section's people; the rest go to `/` |

## Landing

| One-way door | Literal shape                                                                                                                                                                                                                                                                                           | Alternative rejected                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 1. Addresses | `/settings/profile` (`details`, `signature`, `password`), `/people` (`team`, `invitations`), `/service` (`queues`, `quick-replies`), `/brand` (`brand`, `domain`), `/agency` (`companies`, `masters`, `audit`), `/platform` (`agencies`, `accounts`, `ai`, `audit`); `company=<id>` or `company=agency` | one page per tab: every tab change would reload the page, as the whole panel does for links |
| 2. Menu      | a category is one entry of `settingsSections()`: id, icon, tabs, whether it works in a company; the coming "Sales" category is one more entry and one more component                                                                                                                                    | a hand-written menu per page                                                                |

## Criteria

### S1: the page, its menu and its addresses (P1)

1. The categories SHALL be, in this order: My profile (everybody), People, Service, Brand and domain
   (a master or an admin of a company), Agency (master), Platform (super-admin). A thin line comes
   before the first of Agency and Platform.
   - super-admin with no agency -> My profile, Platform; attendant -> My profile only; company admin -> the first four
2. The main navigation SHALL have one "Settings" item, last, for who has more than My profile. An
   attendant has none and opens the profile by their own name. With one category there is no submenu.
3. `/settings` SHALL open People for who manages a team, Platform for a super-admin who does not, My profile
   for the rest. A category that is not the person's SHALL send them to `/`; an unknown
   category to `/settings`; an unknown tab opens the category's first.
4. `/team`, `/admin` and `/profile` SHALL redirect: `/team` to People, or for `tab` = `people`, `invitations`,
   `queues`, `quick-replies`, `brand`, `companies`, `audit` to that tab, `company` kept;
   `/admin` to Platform; `/profile` to My profile. No page of the product links to them any more.
5. Above 820 px the submenu SHALL stay beside the content. At 820 px or less a button
   under the top bar, with "Settings" and the category's name, SHALL open the categories in a drawer from the
   left: 44 px rows, closes by the backdrop, Esc, its button, a drag left, or the current category.
   The page's title is then that button (the `h1` stays for screen readers). Edge drags still open the main menu, not this one.
6. A category that works in a company SHALL have one picker at its top for all its tabs, hidden when
   there is one option, opening on the link's company, else the remembered one. Every
   change of tab or company is written in the address, so a reload or a shared link opens the same place, and clears
   messages of the tab before; a one-time link stays until the person closes it. Who has no active company sees the empty state with a link to Agency > Companies, except in
   People (a master sees "All companies") and Brand and domain (the agency default).
7. A list row SHALL be: name with one secondary line, one status or role, and a chevron that opens the
   item. No other button repeats in rows, except in Invitations. Every row action has a name with its item ("Edit Sales").
   Loading, empty and failed lists say so.
   No list has an introduction above it; hints stay only where they help to fill a field.

### S2: People (P1)

8. Team SHALL list who works in the picked company, and for a master also the agency's masters: name, e-mail,
   and Master, Company admin or Attendant. The chevron opens a panel:
   - for a master: the role in each of the person's companies, with "Remove from the company" (asks, names it); "No access" in it does the same; adding to another active company; a switch
     "Agency master" (turning it off asks); a new password link, which closes the panel and shows at the top like an invitation's, with its second copy on the company's or agency's domain
   - for a company admin: on an attendant of the company, remove; on themselves, change to attendant or leave (both ask); on anybody else no chevron. The agency's masters show by name, without e-mail
   - a master with more than one company, archived ones included, or with none active, has "All companies" in the People picker: everybody of the agency, those of archived companies too, with their one role or how many companies. It is never what the page opens on while there is an active company, and it is not remembered
   - whoever changes their own access gets the page loaded again, so the menu follows it
9. "Invite person" SHALL invite to the picked company, named in the dialog, with the roles the person may give there
   (admin or attendant for a master, attendant for an admin). The link shows once at the top. In "All companies" the dialog asks which.
10. Invitations SHALL list those of the picked company: e-mail and role, then valid until or Expired, and
    cancel (asks) or, when expired, new link. In "All companies" the company shows beside the role.

### S3: Agency (P1)

11. Companies SHALL list name and people, and Active or Archived; the chevron opens a dialog to rename and to
    archive (asks) or unarchive; "New company" adds one. A change shows in the pickers without a reload.
12. Masters SHALL list the masters and the pending invitations of masters; "Add master" invites by e-mail;
    a pending one has cancel (asks) or, when expired, new link; the chevron opens the same panel as in Team. Invitations of masters appear only here.
13. The two audit logs SHALL show what happened (in Platform with the agency under it) and when, 50 at a time with "Load more".

### S4: Service, Brand, Platform, My profile (P1)

14. Service: Queues lists the name, its people and its bot, and Automatic or Manual; Quick replies the shortcut and
    the text. A bot that is off keeps its "Inactive" mark. "New queue" and "New reply" add one. The chevron opens today's dialogs, which gain "Delete" (asks, naming the flows that use the queue); the queue's dialog names its numbers and links to its bot.
15. Brand SHALL show name, colour and logo beside a live preview of a small panel (logo, name, menu and a conversation; no form), one Save, and, when the company set something of its own, a quiet
    "Use the agency's brand", which asks and clears the logo, then name and colour; if one fails, the page shows what is saved and the error. A logo is saved when chosen and has its own
    "Remove logo" (asks), as today. The preview shows the logo a visitor would see, the agency's included. The picker has
    two groups, Companies and, for masters only, Agencies (Renato 2026-12-23: he did not find the agency under "Agency default"), each agency by its name; picking another agency makes it the active one. There the quiet button is "Back to default" and keeps the logo. Domain, in its own tab, has the address as the title with its state, one line of what to do, the records, then the actions; copy buttons, problems, alternatives, register, change and remove stay.
16. Platform: Agencies lists name with usage (companies, numbers, people, each with its limit when there is one) and Active or Blocked; "New agency" adds one; the chevron opens today's
    panel, which gains the identifier. Accounts is today's search by e-mail. AI lists default
    tools, web search, global skills and global MCP servers with their state; the chevron opens that one alone, with a way back. The version stays at the end.
17. My profile: Details has name, language and the e-mail; Signature and Password as today. The page keeps today's behaviour after each save.
18. Every text SHALL be in both catalogs; every screen SHALL work at 1280x800 and 390x844 with no sideways scroll.

### S5: Agencies in the Agency category (amendment, 2026-12-22)

Renato, after using it: "Join Agencies (tab in Platform) in the Agency tab, with a selector and a New agency
button, similar to New company" (translated). Where this and 1, 3, 4 or 16 disagree, this wins.

**Side effects check:** screens only; no route, table or permission changed. A change of the active agency
always loads the page again, so nothing read of the one before stays. **Docs check:** user guide, self-hosting guide, ui-guidelines, STATE.
**Review:** high 1, medium 4, low 6; fixed, or stated in 20 (the one-time link that closes on a
change of the active agency, a link to an own agency). An agency's own domain
(3), where the switch is refused, stays without a browser test.

19. The Agency category SHALL also be of the super-admin, with a first tab Details that only they see: name, identifier,
    usage, limits, the domain to read with a button that manages it (104-one-domain-place), state with block or unblock, and "New agency" beside the picker, in every tab (Renato, 2026-12-23; it was beside the tabs). Platform keeps Accounts, AI and
    the audit log. A super-admin with no team opens in Agency, and so does `/admin`.
20. With more than one agency, a picker at the top SHALL choose it, blocked ones marked; the choice is in the
    address as `agency`. An agency the person works in becomes the active one, as in the top bar, so Companies,
    Masters and Audit log are always of the agency that the picker names. The page loads again then, as from the top bar, and a one-time link closes.
    A link to one of their own agencies opens the active one. Messages and one-time links name their agency.
21. An agency that the super-admin does not work in SHALL show Details and Domain alone (104-one-domain-place), with the link for a new master: being
    super-admin opens no agency's companies or people (05-accounts, Must never). Where they are its master, the Masters
    tab invites and that link is not shown.
22. A new agency SHALL be the one on screen after it is created; its invitation link stays at the top.

## Inventory

Every action of the old pages and where it is now.

| Before                                                                                                             | Now                                                | Criterion |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- | --------- |
| Team > Companies: add, rename, archive, unarchive                                                                  | Agency > Companies                                 | 11        |
| Team > People: invite, change role, add to company, remove, step down, leave, make or remove master, password link | People > Team, the person's panel                  | 8, 9      |
| Team > Invitations: cancel, new link                                                                               | People > Invitations; masters' in Agency > Masters | 10, 12    |
| Team > Queues, Quick replies: add, edit, delete                                                                    | Service                                            | 14        |
| Team > Brand: name, colour, logo, remove logo, back to default; domain                                             | Brand and domain                                   | 15        |
| Team > Audit log                                                                                                   | Agency > Audit log                                 | 13        |
| Admin > Agencies: add, edit, limits, domain, master link, block                                                    | Agency > Details                                   | 19 to 22  |
| Admin > People: search, password link                                                                              | Platform > Accounts                                | 16        |
| Admin > AI: default tools, web search and its test, skills, MCP                                                    | Platform > AI                                      | 16        |
| Admin > Audit log, version                                                                                         | Platform                                           | 13, 16    |
| My profile: name, language, signature, password                                                                    | My profile                                         | 17        |

## Out of scope

| Excluded                           | Why                                                           |
| ---------------------------------- | ------------------------------------------------------------- |
| a "Sales" category                 | the sales redesign adds it (its own thread), after this lands |
| Bots, Numbers, Contacts fields     | they are work areas, not in the approved screens              |
| any api, permission or data change | the page only moves and simplifies screens                    |
| searching people                   | not in the approved screens                                   |

## Side effects

| Item             | Applies? | Where                                                                                   |
| ---------------- | -------- | --------------------------------------------------------------------------------------- |
| Audit sentence   | no       | the api's actions are the same                                                          |
| Tenant isolation | existing | the api's; the page's list only hides                                                   |
| Access           | yes      | 1, 2, 3                                                                                 |
| Error texts      | existing | each form keeps its own; the panel shows its errors inside                              |
| Queue or job     | no       |                                                                                         |
| Realtime         | no       |                                                                                         |
| Old addresses    | yes      | 4                                                                                       |
| Texts            | yes      | 18; unused keys removed                                                                 |
| Docs             | yes      | user guide, self-hosting, README, web `AGENTS.md`, ui-guidelines (settings menu), STATE |

## Assumptions

| Assumption                                          | Chosen default                           | Rationale                                                                    | Confirmed? |
| --------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| where `/settings` opens                             | People for managers                      | one's own profile is one click away by the name; the team is the usual visit | y          |
| one agency or one company was a card (45, 9 and 10) | the same compact list                    | the approved screens have one kind of list                                   | y          |
| people of archived companies                        | reached through "All companies"          | else a person only there could not be managed, as they can today             | y          |
| "Use the agency's brand" also clears the logo       | yes, after asking                        | the label promises the agency's brand whole                                  | y          |
| second menu on the phone                            | a button in the page, not in the top bar | Renato asked for the drawer; departs from ui-guidelines Phone 5, so an AD    | y          |

**Open questions:** none - the product-owner proxy accepted each row above.

## Answers

- Item 2 of the request, 2026-12-22 19:48 UTC: one settings page, side submenu or drawer, options thought out for understanding, mockups first - criteria 1 to 18
- On the first mockup: "I did not like it, still confusing... Too much information. Maybe better to separate by categories and, inside Brand and domain for example, have tabs?" (translated) - criteria 1, 6, 7
- "Can I build it like this?", on the second: "It is PERFECT! Now you understood the soul of the business" (translated) - the whole plan

## Differences from the source

| Source shows                                         | Product shows                                           | Confirmed                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------ |
| AI lists three rows                                  | four: the default tools exist today and would be lost   | y - proxy, 2026-12-22                                                          |
| a person's panel with "Remove from the company" once | once per company, as somebody may work in several       | y - proxy, 2026-12-22                                                          |
| a fictional person's role "Admin"                    | "Company admin", the name used in the rest of the panel | y - proxy, 2026-12-22                                                          |
| the People picker lists companies                    | a master also has "All companies"                       | added by the break round; nothing drawn is removed, told to Renato on delivery |

## Sources

- https://claude.ai/artifact/3cEssMeYhzxBuEn1vPbo4W - binding - the six approved artboards (desktop: brand, domain, people; phone: menu, brand, people), interactive, 2026-12-22
