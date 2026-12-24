# Real screenshots in the README and a Screenshots page

**Approved**: 2026-12-24 - Approved by proxy under Renato's standing authorization of 2026-12-20: "APPROVED WITH CHANGES", all five in the text below.

**Break the plan:** round 1, while building - critical: 0, high: 3 - a screen could leak Portuguese or a local address into a picture: the script refuses both (2, 3); orders carried the "Test" chip and purchase links an address of this machine: the demo sets both (2); the test of an agent shows the raw answer of its tools, in Portuguese by design: left out, and the page says so (3, 5)

## Problem

The README describes the product with three drawings and text. Who arrives from GitHub never sees the panel, the online store, the flow editor or the AI agents.
Renato asked (2026-12-23) for professional, well-cropped images of the platform, all in English and with test data, in the README and on a "Screenshots" page, showing the features, how it works and the store integration.

When this ships, the README opens with a picture of the real panel, each feature has one beside its text, and `docs/screenshots.md` has all of them by area.

## Must never

| Must never                                              | Mechanism                                                                                                                                                                                  | Criterion |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- |
| Data of a real person, number, store or key in an image | the pictures come only from a throwaway stack with a seed written for them: invented names, `+1 ... 555 01xx` phones (reserved for fiction), `example.com` addresses, drawn product photos | 1, 2      |
| A picture shows something the product does not do       | every one is the running panel, only cropped and framed; nothing is painted over it                                                                                                        | 3         |
| The beta notice or the disclaimer loses its place       | the first picture comes after the notice; the disclaimer is not touched                                                                                                                    | 6         |
| The product is presented as WhatsApp's                  | "inbox for WhatsApp" wording as today, no WhatsApp logo in the frames                                                                                                                      | 6         |

## Shape

1. `e2e/demo/seed.ts` (new): the demo workspace, "Maple & Pine", a shop of things for the home, with conversations, contacts, deals, flows, an AI agent and reports, in English
2. `e2e/demo/shots.ts` (new): starts from the seed, drives the panel in English and saves each cropped and framed picture to `docs/assets/screenshots/*.webp`
3. `e2e/run.mjs` (exists): `pnpm screenshots` runs the same stack with that seed and that script. Never in CI
4. `docs/screenshots.md` (new) and `README.md` (exists)

Amounts are in reais: the currency of the installation stays in reais while an online store is on (AD-121), and one currency in all the pictures is what the product really shows. The page and the README say so beside the store.

The AI is a scripted provider (`e2e/demo/provider.ts`): the page says that the answers are scripted, and nothing is claimed about speed or accuracy. Chromium writes the WebP files, so there is no new dependency.

## Landing

No one-way door: no schema, route or dependency change.

The first pictures showed texts of the panel that stayed in Portuguese for an English reader (participants, votes, characters, the day in Reports) and initials that broke an emoji in two. They are fixed here, in `apps/web`. The simulated store takes the address of its purchase links (`saleUrl`).

## Criteria

### S1: the pictures can be made again (P1)

1. `pnpm screenshots` SHALL build, start its own stack, seed, save every picture and remove the stack, and SHALL not read `.env`.
2. Every name, message, product and address on a picture SHALL come from the demo seed or the simulated store, in English; phones are of the 555-01xx range.
3. Each picture SHALL be the panel as it runs at twice the pixels, cropped to what it is about, on one frame style. Each is about one subject, some 800 to 1,000 CSS pixels wide, only the first one, the flow, the board, the phones and the dark one wider; text stays readable at the 830 px GitHub gives it. The script SHALL refuse Portuguese text, local addresses and other phones.

### S2: README and Screenshots page (P1)

4. The README SHALL show seven pictures: the inbox with the sales panel after the beta notice, then phone, sales board, contact, a store deal, an AI agent and a flow with its trace, each beside its text. Each has an alternative text that says what is on it. The three drawings they replace are removed; the banner stays.
5. `docs/screenshots.md` SHALL have every picture by area, each with one line on what it does and a link to its section of the user guide. The README links it at the top and in its features.
6. The beta notice SHALL stay before the first picture, and the disclaimer as it is.
7. All the pictures together SHALL weigh at most 5 MB.

## Out of scope

| Excluded                        | Why                                                  |
| ------------------------------- | ---------------------------------------------------- |
| Video or animated pictures      | not asked; heavy on the page                         |
| The menu of a number in Devices | Renato is deciding on an option that would change it |
| Portuguese pictures             | Renato asked for English only                        |
| Comparing pictures in CI        | only essential tests (AD-114)                        |

**Docs check:** README, `docs/screenshots.md`, `docs/development.md`, `docs/docs-maintenance.md`, `e2e/AGENTS.md`, root `AGENTS.md` - the new command, the new page and when to retake a picture

## Side effects

| Item | Applies? | Where                                                                       |
| ---- | -------- | --------------------------------------------------------------------------- |
| Docs | Yes      | README, `docs/screenshots.md`, `e2e/AGENTS.md`, root `AGENTS.md` "Commands" |
| Copy | Yes      | English and Portuguese catalogs of groups, knowledge and chat               |

**Review:** visual and code, by fresh reviewers, 2026-12-24. Fixed in one pass: pictures were saved at one pixel for each of the page (now two, and the script checks it); times, totals and order numbers of the shop that did not match; crops of the contact, the board and the flow; the list of conversations beside an open panel, whose tabs broke into two lines and whose button was too tight; initials that broke a flag in two. Kept: the first block of the flow is half out of its picture, so that the end of the path shows.
