# Devices, one workspace at a time

**Approved:** 2026-12-25 - asked by Renato himself in the project thread; nothing in it is left for the proxy to decide.

## Problem

Renato, 2026-12-25 (translated): "Put a workspace selector in Devices. The way it is, it looks like something of both." The page lists the
WhatsApp numbers of every workspace together, with the workspace's name in small text. It came in place of moving a number to another
workspace, which he had asked for and gave up when he saw how much would have to change hands (contacts, tags, history).

## Must never

| Must never                                                | Mechanism                                                                  | Criterion |
| --------------------------------------------------------- | -------------------------------------------------------------------------- | --------- |
| A number that stopped is hidden by the choice             | the notice of the inbox shows here for the numbers of the other workspaces | 3         |
| A number is created in a workspace the person did not see | "New number" is of the workspace on screen, and only for who manages it    | 2         |

## Criteria

1. WHEN the person has more than one workspace THEN Devices SHALL have a selector beside its title, and list the numbers of that workspace alone; with
   one, no selector. It opens as every page with a selector does: the link's workspace, the last one picked on any page, the default, the first
2. WHEN "New number" is pressed THEN the number SHALL be of the workspace on screen, named in the dialog, with no other selector; the button SHALL not show
   where the person is not an admin
3. WHEN a number of another workspace is one the inbox warns about THEN the page SHALL say so, with the workspace's name and a link that opens it there
4. WHEN a link comes from something of a workspace (a bot, a department, a contact, the notice of the inbox) THEN Devices SHALL open on that workspace

## Side effects

| Item         | Applies? | Where                                                                   |
| ------------ | -------- | ----------------------------------------------------------------------- |
| Screen, copy | yes      | 1 to 4; no new text; visual review                                      |
| Access       | no       | the api answers as before; the choice only filters what the person sees |
| Docs         | yes      | user guide, self-hosting                                                |

**Review:** a fresh reviewer (2 medium, 3 low, all taken): "Create department" and the first step "Connect a number" keep the workspace, the wording of 3,
two docs. **Visual review:** a fresh reviewer refused one thing, fixed: the dialog of a new number did not say of which workspace it is.
**Side effects check:** screen, copy (no new key), docs - none left.
**Docs check:** user guide, self-hosting, `apps/web/AGENTS.md`.

## Out of scope

Moving a number to another workspace: given up by Renato on 2026-12-25.
