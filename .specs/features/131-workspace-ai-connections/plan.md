# AI connections of a workspace

**Approved:** 2026-12-25 - Approved by proxy (fresh product-owner agent) under Renato's standing authorization of 2026-12-20, with changes,
all taken: the short form, the test after saving, the limit reached on the card, the shared list hidden when empty, choices in groups, the
mark in Personal, "AI defaults" as the name of the tab that stays in Platform.
**Break the plan:** 4 high, 6 medium, 3 low (fresh agent). Taken: the policy for v0.1.0's scope, `createWorkspace` in Personal, the list written by
the trigger alone, `workspaceId` in the audit rows, names of the platform checked in code, `legacy_organization`, a super-admin who is not
of the workspace, the entry "Platform" of the picker, refused hosts, `publicOnly` required, texts of the limits. Left out: an owner on `ai_usage`, because
what is left of a deleted connection is a count of tokens named "Deleted connection".

**Review:** a fresh code reviewer and a fresh visual reviewer, one fix pass ([review.md](review.md)).
**Side effects check:** audit, tenant isolation, access, error texts, migration, screen, copy, docs, decisions - none missing.
**Docs check:** `docs/user-guide.md`, `docs/self-hosting.md`, `docs/architecture.md`, `docs/decisions.md`, the `AGENTS.md` of `packages/ai`, `packages/db`,
`apps/api` and `apps/web`; `docs/privacy.md` stays true.

**As built:** a test that fails also leaves its reason on the card until the page is loaded again; it is not stored. In Workspaces the cards of the
shared connections do not say that a limit was reached, since it is of each workspace: the table of use does.

## Problem

Renato, 2026-12-25: "I want to move the AI connections out of Platform to some other place in Settings, a menu of its own perhaps,
audio transcription included, there can be a tab. Because the owners of the workspaces must be able to manage their own API keys,
right?" Today only the super-admin adds a connection; a workspace admin without one is told to ask for it, and the transcription of the same
workspace is under Bots.

The coordinator told him this reading, and he can still correct it: the admins of a workspace manage that workspace's own keys. The
connections of the platform stay with the super-admin, who chooses which workspaces may use them.

When this ships, a workspace admin opens Settings › AI connections, adds a provider with their key, and picks it in the AI agents and in the
transcription, which is the tab beside it.

## What is there, on `main` at 2c55594

- `ai_connections` has no owner; `workspace_ai_connections` says which workspaces may use each. Agents and the transcription hold a line of that
  list by a composite key, and every use of a connection goes through it (`allowedConnections`, `agentConnection`, `prepareTranscription`).
- The runtime role only reads both tables; the super-admin writes through the owner connection.
- The address guard lets hosts of `AI_PRIVATE_HOSTS` pass, by `http` too: production reaches its LiteLLM that way, with a key that
  only the super-admin should be able to use.

## Must never

| Must never                                                            | Mechanism                                                                                                                                                                                                 | Criterion |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| A workspace reaches the installation's network through its connection | its address is saved only if public (`https`, no host of `AI_PRIVATE_HOSTS`), and each call, in the api and the worker, is made with an empty list of private hosts, so DNS that points inside is refused | 4, 5      |
| A workspace sees, uses or changes the connection of another           | `ai_connections.workspace_id`; the RLS policy of writes asks `app_workspace_visible`; a trigger refuses to put it in the list of another workspace                                                        | 2, 3      |
| A workspace admin changes a connection of the platform                | the policy of writes needs `workspace_id`; the rule looks only among the workspace's own                                                                                                                  | 3         |
| The super-admin's screens show or spend the key of a workspace        | every platform function filters `workspace_id is null`; "Test" too                                                                                                                                        | 6         |
| A key leaves the server                                               | as today: sealed, only its last 4 characters are answered                                                                                                                                                 | 2         |
| What works today stops                                                | no existing connection gets an owner                                                                                                                                                                      | 6         |

## Shape

**Data.** Migration: `ai_connections.workspace_id` (null: of the platform; `ON DELETE CASCADE`). A policy for the runtime role on the rows of its
workspaces. A trigger puts a new connection in the list of its workspace, so everything that uses connections works unchanged, and another refuses
any other workspace in that list and any change of owner. `legacy_organization` leaves `agency_id` empty on them, so v0.1.0 never lists them.
Names are unique among those of each workspace (index), and among the platform's (in code, under the lock, as today). `createWorkspace` gives a new
workspace only connections of the platform.

**Guard.** `Connection` (in `@superbaileys/ai`) gets a required `publicOnly`. `createAiClient` keeps a second dispatcher with no private host for them.
One function of `packages/db` opens a stored connection for the api, the bot turn and the transcription, and sets it from the owner; the
three copies of that code go.

**Routes** (session, `withTenant`, admins of the workspace: 404 when invisible, 403 to an agent):

| Route                                        | Answer                                                                                            |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /workspaces/:id/ai-connections`         | `{connections, shared, usage}`: its own in full; of the platform only name, provider and use here |
| `POST /workspaces/:id/ai-connections`        | 201, the item; 409 `limit_reached` past 20, `name_taken`                                          |
| `PATCH`, `DELETE .../ai-connections/:connId` | as the platform's; 404 for one of the platform                                                    |
| `POST .../ai-connections/:connId/test`       | as the platform's; 20 a minute for a person                                                       |

`GET /ai-connections` (the pickers) adds `own` to each choice.

**Screen.** A category "AI connections" in the menu of Settings, after Sales, with the tabs "Connections" and "Audio transcription", and the
picker of the workspace at its top. For the super-admin the picker has, under "Platform", "Shared connections": today's screen,
as the default brand is in Brand and domain (AD-144). It leaves Platform, and the transcription leaves Bots; the old addresses redirect.

- A workspace: its own connections as cards (Test, Edit, Delete in the menu), then "Shared by the platform", read only, then the use of the month.
- The form asks the provider, the name and the key; the address only when there is one to give (Cloudflare, LiteLLM, Ollama, another provider, or one
  already changed). Default model, models with images and the monthly limits are under "More options". Saving a new key tests the connection.
- Personal has one workspace and no picker: the super-admin sees the connections of the platform and those of the workspace (marked) in one list, and adds
  to the platform, as today. An admin who is not the super-admin sees what a workspace sees.

## Criteria

### S1: data, rules and guard

1. WHEN an admin adds a connection to their workspace THEN only that workspace SHALL be able to use it, at once, in agents, transcription and builder
2. WHEN connections of a workspace are read THEN an admin of it SHALL get its own, without the key; an agent 403; somebody else 404
3. WHEN a workspace admin sends the id of a connection of the platform or of another workspace to a change, delete or test THEN it SHALL be 404; and the
   database SHALL refuse the runtime role such a write, and anybody a line that lets another workspace use it
4. WHEN the address of a workspace's connection is `http`, internal, or a host of `AI_PRIVATE_HOSTS` THEN it SHALL be refused, on creation and on change
5. WHEN a call goes out on a workspace's connection, from the api or the worker THEN no private address SHALL be reached, whatever `AI_PRIVATE_HOSTS`
   says, while the platform's connections SHALL reach the listed hosts as today
6. The super-admin's list, change, delete, test, allowing and usage SHALL know only connections of the platform, and what exists today SHALL be one of those
7. WHEN a connection of a workspace is in use THEN deleting it SHALL be refused with the names, as today
8. WHEN a workspace is erased THEN its connections SHALL go with it
9. Two connections of one workspace SHALL not have the same name; one of the platform, or of another workspace, may
10. The log of the workspace SHALL say who added, changed and deleted its connections

### S2: the screen

11. The menu SHALL have "AI connections" for workspace admins and the super-admin, with the tabs; Platform and Bots SHALL no longer have theirs, and the old
    addresses SHALL lead there
12. WHEN a workspace has no connection THEN the screen SHALL invite its admin to add one; the texts that said to ask the platform SHALL link here
13. WHEN a choice of an agent or of the transcription has connections of the workspace and of the platform THEN they SHALL be in two groups
14. In Personal the super-admin SHALL see one list and no picker
15. On a workspace's own domain an admin SHALL manage its connections as on the main address
16. LiteLLM and Ollama SHALL not come with an internal address in a workspace's form, whose hint says that it must be public
17. WHEN a connection is added, or its key or address changes THEN it SHALL be tested, and a failure SHALL say what is wrong and keep the connection
18. WHEN the month's limit is reached THEN the card SHALL say so; for a shared one, that the platform's administrator can raise it

## Slices

S1 (1 to 10), S2 (11 to 18). One pull request.

## Decisions to approve

1. The category is "AI connections"; the tab "AI" of Platform (default tools, skills, web search) stays where it is, since it is of the platform alone, and is
   called "AI defaults".
2. Workspace admins may add connections with no permission from the super-admin: the key and its cost are theirs.
3. The super-admin's screens do not list the connections of workspaces; the log of the platform says that one was added, as it says everything.
4. The monthly limits stay in the form of a workspace's connection, with today's defaults: they protect the owner of the key from a bot that talks too much.
5. 20 connections for each workspace.
6. A server of one's own (LiteLLM, Ollama) in a workspace needs a public `https` address.

## Side effects

| Item             | Applies? | Where                                                                              |
| ---------------- | -------- | ---------------------------------------------------------------------------------- |
| Audit sentence   | yes      | 10: today's sentences, with the workspace on the row                               |
| Tenant isolation | yes      | 2, 3; `findRlsGaps`                                                                |
| Access           | yes      | 2, 3, 15                                                                           |
| Error texts      | yes      | `blocked_url` and `limit_reached` in a workspace's words                           |
| Migration        | yes      | additive; `pnpm compat:check`                                                      |
| Screen, copy     | yes      | 11 to 18; visual review                                                            |
| Contact data     | yes      | no new place; the list of who receives data already reads the connection of agents |
| Logs             | yes      | nothing new                                                                        |
| Paid service     | no       | each workspace brings its own                                                      |
| Docs, decisions  | yes      | user guide, self-hosting, architecture, privacy, `AGENTS.md` files; a new AD       |

## Out of scope

Giving a connection of a workspace to another; turning a shared one into its own; web search keys and MCP servers, which have their own places.
