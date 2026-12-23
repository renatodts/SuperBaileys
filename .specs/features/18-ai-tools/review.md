verified_sha: 3157cd0aacb91b849246d51c8cacc6e35f665879
fix_pass_sha: 25f61f6ce711658cd3830abb905a0dde40e38bbd

# Review: 18-ai-tools (native CRM tools, default tools, skills, Admin › AI)

**Verdict: ready after the fix pass.** A fresh reviewer sub-agent read the diff `1114a85..3157cd0`
against the plan. It found no critical issue. Checked and holding: CRM tools take no contact or
company id and run under `withTenant`; every write locks the conversation and re-checks owner,
run, turn, `bot_off`, "Don't use bot" and 1:1 (criterion 14); `aiActions` are written in the
tool's transaction and survive `applyAiTurn`; RLS and the REVOKE on `ai_settings` /
`ai_global_skills`; the super-admin check on every `/admin/ai` route; the search key never leaves
`web.ts` (errors are codes); `readPage` uses an empty private list, 80/443 and re-checks every
redirect. UI: deletes use `ConfirmButton` (`Modal`) with the texts of criteria 22 and 25, and
`SkillForm` focuses "Name" except on a phone.

## Findings and the fix pass

| #   | Severity | Finding                                                                                                                           | Outcome                                                                                                                                             |
| --- | -------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | high     | An agent could not be saved once a picked field or tag was deleted (400 `invalid_crm`), against criterion 13a                     | fixed: `deleteField` / `deleteTag` remove the key or tag from every agent's `crm`; `updateAiAgent` drops stale stored picks (`livePicks`); api test |
| 2   | medium   | A field deleted and recreated with the same key was picked again silently                                                         | fixed by the cleanup of 1                                                                                                                           |
| 3   | medium   | The `bot_tools` history listed tools that were not offered, with names the model made up                                          | fixed: only offered tools are recorded; an unknown name shows cut to 40 characters                                                                  |
| 4   | medium   | The 60 s deadline was checked only before model calls; the company slot TTL (120 s) could expire mid-turn                         | fixed: no tool runs past 60 s (`erro: limite de tempo do turno`); slot TTL 240 s; loop test                                                         |
| 5   | medium   | "Test search" spent provider credits outside the monthly limit                                                                    | fixed: it takes from the monthly instance limit (`takeInstanceSearch`); api test                                                                    |
| 6   | low      | A trailing-dot host (`litellm.`) passed the AI_PRIVATE_HOSTS name check                                                           | fixed in `guard.ts` and `web.ts`; web test                                                                                                          |
| 7   | low      | NAT64, 6to4 and IPv4-compatible IPv6 were not blocked at DNS time                                                                 | fixed: `64:ff9b::/96`, `64:ff9b:1::/48`, `2002::/16`, `::/96` blocked; web test (also closes the 13-ai-agents review note)                          |
| 8   | low      | A blank `valor` answered `erro: argumentos inválidos` instead of criterion 15's text                                              | fixed in `toolArgs`; unit test                                                                                                                      |
| 9   | low      | After the 8th tool call the loop still offers the route tools, while criterion 8 says "no tools"                                  | kept on purpose: the model can still hand off or close; recorded in AD-038                                                                          |
| 10  | low      | Actions and found links are stored as `state.aiActions` / `state.aiUrls` (string lists), not `state.ai.actions` / `state.ai.urls` | kept: same behavior, recorded in the plan's "Settled mid-build" and AD-038                                                                          |
| 11  | low      | The key hint shows 4 characters, most of a short key                                                                              | fixed: a Tavily key needs at least 16 characters                                                                                                    |

Gates after the fix pass: typecheck, lint, all unit and integration tests, build and `pnpm e2e`
(32 passed, 1 skipped by design) green.
