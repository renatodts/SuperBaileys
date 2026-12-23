verified_sha: 837a69cf3df481e5b3e4f90ba0b8387f1e15bf4d
fix_pass_sha: be15ccb78b5da437053f09eee0be15aaaffda402

# Review: 02-baileys-gateway

**Verdict: changes needed.** Most of the plan was built as written, and every package suite
passes (wa-gateway 77, worker 7, db 51, api 21, shared 2, config 18). But one `## Must never` row
breaks on a reachable path: a session whose lock is lost while `start()` is still waiting creates
an orphan Baileys socket after it has ended, and a second socket for the same number then starts.
Also, the go-live smoke test (Q5) cannot be checked as the README writes it, `wa connect`
reports a timeout for a number that is already connected, and a repeat of a delivered message
after its `expiresAt` is reported `failed expired`.

There is no screen in this feature and no captures folder, so there are no capture tables. No app
process was started. All probes ran as throwaway Vitest files in `/tmp/sb-probes` (outside the
repository). They used the repository's own fake-socket harness and throwaway test databases
(`createTestDatabase`), plus Redis under random prefixes. No data that the dev stack holds was
changed.

## Findings

1. **Must never "Two processes run the same WhatsApp session at once" breaks when the lock is lost during `Session.start()`.**
   `start()` takes the lock, then awaits `publish('connecting')`, which runs on the general Redis
   connection (`maxRetriesPerRequest: null`, so it waits out an outage), and then awaits
   `usePostgresAuthState`. If a renewal fails during either await, `onLockLost` marks the session
   ended, tears it down and calls `onEnded`, and the manager forgets it. `start()` then carries on
   and calls `createSocket()`, which never checks `this.ended`
   (`apps/wa-gateway/src/session.ts:117-138, 140`). The orphan socket connects. Nothing holds it,
   so nothing ever destroys it. The next reconcile pass takes the now-free lock and starts a
   second socket for the same number in the same process. WhatsApp then drops one of them with
   440, and the live session parks the number as `replaced`.
   Probe `/tmp/sb-probes/gw/lockloss.test.ts`:
   - **Input:** a publisher whose `connecting` publish waits on a gate; lock timings
     `renewMs: 50, staleMs: 200`. The probe deletes `wa:lock:<id>` while `start()` is stuck,
     waits for `isEnded`, opens the gate, then starts a second `Session` for the same number.
   - **Returned:** `after lock loss: isEnded= true onEnded calls= 1 sockets created= 0`, then
     `start() returned true`, `sockets created after release= 1 connects= [ 1 ] destroyed= [ false ]`,
     then `second session start: true live sockets: 2`, with statuses
     `['disconnected', 'connecting', 'connecting']`.
   - The trigger in real use is a Redis stall of more than about 10 s (one renewal) while a
     session is starting, for example a Redis restart during gateway boot.
2. **The Q5 go-live smoke test cannot be checked as written. This breaks the quoted reply "send and receive a text".**
   README step 2 says "the worker log shows `wa-inbound` processed and `pnpm wa list` shows the
   number with a recent message". `formatRow` (`apps/api/src/cli/wa-commands.ts:117-126`) prints
   id, status, desired state, phone, `seen=` and label, but never `last_message_at`. The worker
   logs only `failed` for the WhatsApp queues (`apps/worker/src/main.ts`, no `completed`
   listener). So Renato's gate step for receiving a text has nothing to look at.
   Probe `/tmp/sb-probes/cli/cli.test.ts`:
   - **Input:** a row with `last_message_at = now`, then `wa list`.
   - **Returned:** `"<id>  connected  desired=running  5511999998888  seen=2026-12-20T05:06:41.156Z  \"Vendas\""`,
     with no message time.
3. **`wa connect` on a number that is already connected exits 2 with "timed out waiting for the number to connect".**
   `waitConnected` accepts only a `connected` status whose `last_status_at` is newer than the
   moment the command ran. A held, open session publishes no new status when it is asked to
   connect again (heartbeats touch only `last_seen_at`). So an operator who checks a number with
   `wa connect` is told that it failed, after the full timeout (180 s by default). The same
   happens for `wa stop` followed quickly by `wa connect`, before the gateway reconciles.
   Probe, same file:
   - **Input:** a row with `status = 'connected'`, `desired_state = 'running'`,
     `last_status_at` one hour ago, `last_seen_at = now`, then `wa connect <id> --timeout 2`.
   - **Returned:** `connect exit 2 out ["timed out waiting for the number to connect"]`.
4. **A repeat of a message that was already sent is reported `failed expired` once its `expiresAt` has passed.**
   This contradicts criterion 20 ("a repeat SHALL publish `sent` again with the same id").
   `processSend` checks expiry before it looks at `wa:sent:<clientMessageId>`
   (`session.ts:302` comes before `:310-326`). A caller that retries with the original payload
   (same `clientMessageId` and `expiresAt`) after expiry gets `failed` for a message the
   customer already received. The inbox would show a delivered message as failed.
   Probe `/tmp/sb-probes/gw/repeat.test.ts`:
   - **Input:** an open session; `enqueueSend` with `expiresAt = now + 1.5 s`; wait for `sent`;
     wait 2 s; `enqueueSend` again with the same input.
   - **Returned:** `sent to WhatsApp: 1 updates: [["sent","WAMSG1"],["failed","expired"]]`.

## Notes

- The status dashboard ("keep them ... updating our status dashboard" (translated)), and Q5's condition that it shows the real-phone gate as pending, are outside the repository and could not be checked here. They are the coordinator's step.
- `GatewayManager.pass` overwrites `held.desiredVersion` with the latest version on every pass (`manager.ts:250`). A `wa connect` that a pass reads just before a 401/403/440/qr_expired is then undone by the park, which criterion 17 says must not happen. The window is narrow and no probe was run.
- `logout()` and the 401 path wipe the keys (`wipeAuthKeys`, outside the write chain) before `finish()` destroys the socket. A `creds.update` or `keys.set` that Baileys issues in between could re-insert rows after the wipe. This was not probed, because it needs a real socket.
- In `logout()` on an open socket, a send job that the closing worker moves to `delayed` after `failWaitingSends` took its snapshot survives. That job later fails `expired`, not `logged_out`.
- After `APP_SECRET` changes, `wa connect` and `wa pair` fail again with `auth_unreadable` every time. Only `wa logout` followed by `connect` relinks, and the README does not say so. `wa connect` also waits out its full timeout on `auth_unreadable`, because `disconnected` is not in `FINAL_FAILURES`.
- `AuthKeyUnreadableError` is caught only when the creds are read at start. A key row that cannot be decrypted later throws inside Baileys and does not produce `auth_unreadable`.
- Baileys logs some nodes and payloads at warn/error (`messages-recv.js:786, 919` newsletter content, `socket.js:1337` stream error nodes). Pino redaction covers only top-level and one-level `text`/`caption`. This is a residual risk for the "no message text in logs" row; the newsletter paths are out of scope.
- A reconcile pass is serial. A session start stuck on Redis or Postgres blocks every nudge, which breaks criterion 2's 2 s target. It can also hold SIGTERM shutdown past 10 s, until the forced `exit(1)`.
- `wa pair` does not validate `--timeout` the way `wa connect` does.
- `toReaction` sets `reactorJid` from `reaction.key.remoteJid`, which is the chat JID, not the person who reacted. This is harmless in one-to-one chats.
- The plan's criteria list has two items numbered 19 and none numbered 27. The code and tests call the dead-socket criterion "27".
- An inbound upsert that cannot be decrypted (CIPHERTEXT stub, `message` null) is dropped silently, with no event.
- Q1 (CLI only on Postgres and Redis, no HTTP route), Q2 (README text on the ban limit), Q4 (`.env.example` and README warnings), Q6 (both new rows: only the logout, 401 and 411 paths reach the wipe or `logout()`; `invalid_recipient` before sending) and Q7 (scope) all match what was built.
