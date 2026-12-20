# 14-forwarded review

Fresh reviewer sub-agent on 0440e53: 0 findings. Checked criteria 1-8, zod `.catch(undefined)` on an
optional field (zod 4), reactions and edits keep `payload.forwarded`, and that no optimistic or realtime
path builds a `TimelineItem` by hand (only `GET /conversations/:id/messages` does).

Note fixed in the fix pass: the plan said "non-negative" while the schema uses `.positive()` (0 carries
no meaning); the plan now says positive.

Notes left open: kinds stored as `other` (polls, video notes) never show the label; messages stored
before this feature have no flag; gateway and worker must deploy together (they do, from one push).
