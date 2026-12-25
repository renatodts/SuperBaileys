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
2. WHEN "New number" is pressed THEN the number SHALL be of the workspace on screen, with no other selector in the dialog; the button SHALL not show
   where the person is not an admin
3. WHEN a number of another workspace is disconnected THEN the page SHALL say so, with the workspace's name and a link that opens it there
4. WHEN a link comes from something of a workspace (a bot, a department, a contact, the notice of the inbox) THEN Devices SHALL open on that workspace

## Side effects

| Item         | Applies? | Where                                                                   |
| ------------ | -------- | ----------------------------------------------------------------------- |
| Screen, copy | yes      | 1 to 4; no new text; visual review                                      |
| Access       | no       | the api answers as before; the choice only filters what the person sees |
| Docs         | yes      | user guide, self-hosting                                                |

## Out of scope

Moving a number to another workspace: given up by Renato on 2026-12-25.
