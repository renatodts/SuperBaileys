verified_sha: 57227822d7879e66d12ce95dcb7b3cb765f1db89
fix_pass_sha: 0ef5084d88a8e80e6330504d957a124b64d3eb53

**Verdict: not ready - two confirmed problems to fix.** Finding 1 makes registration impossible for the root name of many Brazilian domains, and may take the agency's site down without the warning the approval asked for. Finding 2 gives the wrong instruction in a rare case. The rest of the request, the quoted replies and the `## Must never` rows hold in the code and screens read.

## Findings

1. **A root domain under a suffix missing from a fixed list gets the wrong records, no warning, and never verifies** (criteria 3, 9, 14; condition 2 "Protect the agency's website").
   - Cause: `findZone` (`apps/api/src/domain-net.ts`) starts at the parent unless the `ROOT` pattern matches. The pattern lists only some second-level suffixes: `pro.br`, `adm.br`, `arq.br` and `psc.br`, for example, are absent. For `agencia.pro.br` it finds the registry's zone `pro.br` and asks the registry's servers. They only refer to the agency's servers, which the code reads as "no record". That is not a failure, so the system resolver fallback never runs. `looksLikeRoot` (`apps/web/lib/domains.ts`) has the same list.
   - Probe: throwaway script with the real `createDomainNet` and Node resolver, against local DNS servers acting as resolver, registry (referral only) and the agency's own server. The correct TXT and A records were present in every case.

     | Domain                     | Zone found       | Lookup result               | Records shown                                         |
     | -------------------------- | ---------------- | --------------------------- | ----------------------------------------------------- |
     | `agencia.com.br` (control) | `agencia.com.br` | TXT and address found       | A `@`, root warning on                                |
     | `agencia.pro.br`           | `pro.br`         | `{"txt":[],"addresses":[]}` | CNAME `agencia` first, A as alternative, `root=false` |
     | `painel.agencia.pro.br`    | `agencia.pro.br` | TXT and address found       | correct                                               |

   - In the running app, typing `agencia.com.br` in the dialog shows the site warning; typing `agencia.pro.br` does not, and the hint still says the site stays where it is.
   - Effect: the master changes the site's address with no warning, then the card says "TXT missing" and "address missing" forever.

2. **A domain that another agency already holds is reported as "opens another site", not "taken"** (criterion 5; condition 3 "Say what to fix").
   - Cause: `recordClaimHttps` sets `taken` only when the HTTPS probe returned `ok`. Once the other agency is live on the host, the brand route answers with that agency's id, so the probe returns `other_site` and the uniqueness check is never reached. `taken` can appear only if the other agency goes live between the probe and the write.
   - Probe: throwaway database, api built with `buildApp`; DNS stubbed, and the HTTPS probe stubbed to call the api's real `/branding` with the claimed host. Agency A claimed `painel.x.com.br`; the super-admin gave it to agency B; A's TXT and address were right; A ran a check. Result: status `verified`, problems `[]`. The view 11 minutes later: `error`, `["other_site"]`.
   - Effect: for 10 minutes the card says HTTPS is being activated, then tells the master to check where the domain points, which is already right. The needed step, asking the administrator, is never shown. Nothing is taken over: B keeps the domain.

## Notes

- A verified claim whose DNS later breaks still says "the DNS is right, activating HTTPS" above the problem lines, for the rest of the 10 minutes (read in code).
- A subdomain delegated as its own DNS zone probably hits finding 1's referral problem too, since the lookup starts at the parent (not probed).
- `www.agencia.com.br` gets no site warning; the plan asks only for the zone's own name.
- "Check now" within 10 seconds of the last check returns the old state without saying so; criterion 10 allows it.
- On opening the card more than 10 minutes after verification, "error" can show, possibly with no reason, until the first check returns (read in code).
- The Caddy and Traefik setup was read, not run: issuing, renewal and refusal at the edge rest on the plan's sandbox evidence.
- Screens: none, off, off with a live domain, pending (short and full names), root, verified, error, active, replace dialog, remove dialog, refused removal and the Admin field were opened at 1280x800 and 390x844. No horizontal overflow on the card states. Card states used responses stubbed in the browser; Admin was real, with the feature on only.
- `pnpm e2e domains` passed at both sizes; `/api/internal/tls-allowed` and its percent-encoded form answered 404 through the web app.
