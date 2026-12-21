verified_sha: 1e24f9d9d252213cae3dca7db98d62f779d7000d
fix_pass_sha: 1c8f1b18cd271cb030f050d6893623a85d514065

# Review: 45-default-org (commits 72478ac..1e24f9d, working tree clean)

**Verdict: mostly matches the request and the plan. There are two problems a probe confirmed (one breaks a quoted reply, one is in the README) and one criterion-16 gap. Fix these before merge.**

Setup creates the default agency and company with the super-admin as master and admin, in one
transaction. Migration 0038 only sets the flags. `masterSelf`, the progressive cards, the dialogs
and the side panel all work as criteria 1-15 and 17 say. Tenant isolation, roles and invitations
are untouched. Only `@superbaileys/ui` components are used (`Modal` from `../ui` is a re-export
of the package's `Modal`).

How it was checked: I read the request and the plan (each `## Answers` reply and condition), the
whole diff, `admin.tsx` and `team.tsx` in full, `completeSetup`, `createAgency`, the migration and
the README. I ran two throwaway vitest probes against a fresh migrated database each
(`/tmp/scratch45/probe.test.ts`, run with `vitest --root /tmp/scratch45`). I ran two throwaway
Playwright specs on the e2e stack (built at 18:07 from HEAD, deleted afterwards). They ran at
1280x800 and 390x844 with screenshots in `/tmp/scratch45/shots/`, and reached states the seed
lacks by stubbing in the browser: `GET /api/setup` → `{needed:true}`, `GET /api/account/companies`
cut to one item, `POST …/block` → 500, `POST …/archive` → 200, `POST /admin/agencies` → delayed
409. Nothing in the dev data or outside the repository changed, except `/tmp/scratch45` and
Playwright's ignored `e2e/.results/`.

Captures: none for this feature (plan: "no binding capture"), so there are no inventory tables.

## Findings

1. **Condition 3 of the Answers is broken: new success lines outside the approved list.** The
   PO reply says "Success lines use only the strings listed above". The list is "Agência criada.",
   "Agência salva.", "Empresa criada." and "Empresa renomeada.". The build adds "Agência
   bloqueada." and "Agência desbloqueada." (`admin.tsx`, `EditAgency` → `onStatus`), and "Empresa
   arquivada." and "Empresa desarquivada." (`team.tsx`, `Companies.act`). None of these existed at
   72478ac.
   Probe: Playwright as mara on `/team`, `POST /api/account/companies/*/archive` stubbed to 200,
   "Arquivar" on "Outra Empresa", then confirm. The `p.ok[role="status"]` line read
   `Empresa arquivada.`.
2. **The README states that setup joins CLI-made agencies, but on a fresh install it creates a
   second agency.** README (Accounts and access): "If agencies were created with the CLI before
   anyone ran setup, setup joins the default agency instead of creating a new one." On a fresh
   install, migrations run on an empty database, so 0038 marks nothing. `agency add` then calls
   `insertAgency` without `isDefault`, so no default exists when `/setup` runs, and setup creates
   a new default agency beside the CLI one. This matches criterion 5's own example ("two agencies,
   none default → created"), so the code follows the plan. But the README and the plan's H1
   wording ("setup now joins an existing default agency") describe the CLI-before-setup case
   wrongly. Only an install upgraded from before 0038 with exactly one agency is joined.
   Probe: fresh migrated database, then `insertAgency(tx, cli, {name:'Cliente', slug:'cliente'})`
   with one company, then `completeSetup({… companyName:'Minha'})`. It returned
   `{"status":"created","agencies":[{"name":"Cliente","d":false},{"name":"Minha","d":true}],"masters":1}`.
3. **Criterion 16 fails for "Bloquear"/"Desbloquear" in the agency side panel: the error is not
   inside the dialog.** `onStatus` runs through the `Agencies` runner, so its error goes to the
   page's `ErrorLine` and its success to the page's status line. The panel shows nothing.
   - At 390x844 the panel is a modal sheet over the page, so the error is hidden behind it and
     the person sees no feedback at all.
   - At 1280x800 the error appears above the page content, not in the panel.

   Probe: Playwright as sara, `/admin` → "Editar" → "Bloquear" → confirm, with
   `POST …/block` stubbed to 500. Result: page `p.error` count 1, panel `p.error` count 0, panel
   still open. Screenshot `phone-admin-block-error.png` shows only the sheet;
   `desktop-admin-block-error.png` shows "Algo deu errado. Tente de novo." above the card,
   outside the panel.

## Notes

- Setup joining a default agency skips the users limit. Probe: a default agency with
  `limits.users: 0`, then `completeSetup` returned `created` with 1 master. `masterSelf` refuses
  in the same case (criterion 8). The CLI `master add` path skips the limit too, and the spec
  sets no rule for the join.
- `/setup` still says "Crie a conta de super-admin desta instalação" and the button reads "Criar
  super-admin", although setup now also creates the agency and company. This is copy only, and
  the spec did not ask for a change.
- "Gerar link de master" in the side panel puts the one-time link on the page. At 390x844 it sits
  behind the sheet until the panel is closed, the same placement as finding 3.
- Pessoas hides company names whenever there is one active company. `/account/members` still
  returns memberships in archived companies, so a person in one active and one archived company
  shows two unlabelled role selects. Read from code only; not probed.
- In "Nova agência", checking "Eu serei o master desta agência" unmounts the e-mail input, so an
  e-mail already typed is lost if the box is unchecked again (criterion 16 "keep what was
  typed", minor).
- In the one-agency card there is no "Principal" badge. That matches criterion 9, where the
  badge is only in the list.
- After creating an agency with `masterSelf`, the top bar's agency list is not refreshed until
  the next page load.
- At 1280x800, opening the side panel scrolls the page so the "Administração da plataforma"
  heading leaves the view (screenshot `desktop-admin-block-error.png`). This is cosmetic.
- Checked and fine: migration 0038 is additive, with UPDATE only when exactly one agency (and
  one company in it). The partial unique indexes match door 1. `freeSlug` and `slugOf` respect
  the 60-character cap. A blank `companyName` is refused before any write (zod `trim().min(1)`
  and `completeSetup`). `masterSelf` with `limit_reached` rolls back inside `withSystem`. The
  e-mail field is never pre-filled and the checkbox starts unchecked. The busy label reads
  "Criando…". A refused create keeps the modal open with "Este identificador já está em uso"
  inside it. The invite modal shows no company select when there is one company to choose. The
  secondary add buttons are plain (not `primary`).
- `pnpm verify` in this checkout ended `EXIT 0` before any probe ran.
