# Review

## Release 1 (criteria 1-6, 10 gateway half, 20)

verified_sha: 6e9e55708f7402569053c2122399585e20b87d4d

Fresh reviewer sub-agent, 2026-12-22. Verdict: does what was asked on the main path; three edge paths to fix.

### Findings (all fixed in the fix pass)

1. A send job the gateway cannot read was removed without a word when the number logged out (`failWaitingSends`). Now reported `failed` from its ids alone.
2. The expiry of a person's request did not remove its fetch job, and a failure of an old job failed a newer request. The expiry carries `attempt`; a job older than `requestedAt` is skipped, and a failure carries `askedAt`.
3. A file the business sent from its phone was asked for under the contact's phone jid, not the chat it was sent to. `payload.mediaChatJid` keeps it.

### Notes

- `waSendRefSchema` required a valid `at` (fixed too: ids only).
- An old audio that is downloaded follows the usual path, so automatic transcription may run on it.
- If Redis fails between the commit and the enqueue, the file stays pending with no expiry (as before, for every fetch).
- Messages sent from the phone before this release have no stored chat address: the contact's address is used.
