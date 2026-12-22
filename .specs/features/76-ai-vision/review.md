verified_sha: ce84d343e0cac7f0f9fc8e8303f139341cd1a170
fix_pass_sha: 472aa1983e2add90b1278da36b85bffeb24ff581

# Review of 76-ai-vision

**Verdict: it does what the request and the answers ask, with one low problem.** When the request with a photo fails late in a
turn, the promised second try without photos does not happen. No path was found where a photo goes out without the switch and an
accepted model, where an old, deleted or other conversation's photo goes, or where the tokens are miscounted.

How it was checked: the request, the five quoted answers, the conditions, the 14 criteria and each `## Must never` row were read
against every changed source file and the code around it (tool loop, context of one-to-one and group turns, cancelled bot messages,
media states on arrival, tenant policy of the connections, duplicate and update of an agent). Two throwaway scripts ran outside the
repository: one on the converter, one on the tool loop. The changed test files of worker, db, api, ai and bot-engine were run on
their own throwaway databases and pass. No other database copy was needed. Not done: full suites, build, browser specs, looking at the screens, any
real provider or real WhatsApp photo, and the ffmpeg version of the production image (6.1.1 was used here).

## Findings

1. **Low. A photo request that fails late in the turn ends in an error, not in an answer without photos** (criterion 7; `## Must
   never` row 4). In `packages/ai/src/loop.ts` a failure with photos drops them and goes round again, but the top of the loop first
   checks the limits of the turn (6 model calls, 60 s) and returns `ai_timeout`. The worker then hands the customer to a person with
   an AI error. It needs a turn that uses tools: every one of its calls carries the photos again.
   - Probe: `runToolLoop` with the default limits, one photo, a simulated clock, and a model that asks for a tool while it sees the
     photo and answers once it does not.
   - Result: failure on call 1 -> the answer without the photo, as it should. Two calls of 16 s, then a 30 s timeout on call 3 ->
     **error `ai_timeout`**, no call without the photo. Failure on call 6 -> **error `ai_timeout`**, the same.
   - Expected by criterion 7: the same turn asks again without photos and the customer gets that answer. A text-only turn that
     fails this late also ends in an error, so this breaks the promise of the plan and not older behavior. Either keep room for that
     one call or write the limit into the criterion.

## Notes

- Log: `imagesDropped` is also true when photos left because of the 90% rule, so the log cannot tell that from a failure (criterion 9).
- Log: when photos were chosen but none could be read (storage down, conversion failed), the result has no `images` field, so the log looks like a turn with no photo.
- Prompt: the notice about images is added when photos are chosen, before they are read; if none can be read, a turn without photos still carries it (criterion 10 says only with photos). Harmless.
- An empty answer (status 200, no text) to a request with photos is not treated as a failure: it is asked again with the photos, and a second one ends the turn as `empty_answer`.
- The 90% check inside a turn adds only that turn's own tokens; what other conversations spend meanwhile is seen on the next turn.
- The 30 s wait for a download counts from WhatsApp's time of the message, not from when it reached us, so a photo delivered late may not be waited for. The wait for audio works the same way.
- Any message of the bot counts as "the bot answered", a flow's greeting included: photos sent before the greeting count only as "the last recent one". This is the literal text of criterion 4.
- Up to 10 turns at once, each converting up to 3 photos of up to 50 megapixels: the worker's memory under that load was not measured.
- An image name longer than 1000 characters, or a list of over 1000, is refused by the general body check and not with `invalid_image_models`.
- The converter was right on grayscale, lossy webp, transparent PNG and a photo stored sideways (it comes out upright).
- `.specs/STATE.md` already says the feature was delivered through a pull request; that is not true yet at this commit.
