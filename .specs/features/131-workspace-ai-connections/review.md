# Review: 131-workspace-ai-connections

2026-12-25, one pass by a fresh code reviewer (security first) and one by a fresh visual reviewer over real screenshots.

## Code

No high finding. Security, erasing a workspace (also on a restored backup) and what v0.1.0 needs were checked with nothing found.

| Severity | Finding                                                                                           | Outcome                                                 |
| -------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| medium   | In Personal the badge and the use stayed old after a platform connection was edited               | fixed: the two reports are read together                |
| low      | In Personal a failed read of the workspace's own connections was silent                           | fixed: it says that the list could not be loaded        |
| low      | The test chats told a workspace admin to change `AI_PRIVATE_HOSTS`                                | fixed: only the platform's Test says it                 |
| low      | The user guide still named the tab "AI"                                                           | fixed                                                   |
| low      | No test of `publicOnly` in the turn of an agent                                                   | fixed; the transcription uses the same `openConnection` |
| low      | The groups of a choice had no test; the list of Personal and a workspace's domain still have none | groups in e2e; the rest accepted                        |

## Screens

1280x800 and 390x844, light and dark.

- Fixed: a refused key only in a toast; the table of use cut at the right; "Not used yet" beside "limit reached"; the badge that wraps on a phone; no
  heading over the workspace's own connections; what is on screen for a super-admin of no workspace; the empty state and the hint of the transcription.
- Left as they were before this feature: the Personal cards (121), the hint of the provider, the "Set up" label (123), the table of AI defaults, the
  agent page that does not say that its connection has no key.
