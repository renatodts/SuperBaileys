# packages/channel

Placeholder from the skeleton: `src/index.ts` holds no code yet. It was meant for a channel
interface over WhatsApp; the Baileys code lives only in `apps/wa-gateway` (AD-012) and the
contracts between processes live in `packages/shared`.

## Rules that bind it

- AD-012 - do not move Baileys here
- Index and full text: [decisions](../../docs/decisions.md)

## How to test it

- `pnpm --filter @superbaileys/channel test` (passes with no tests)

## Do not

- Do not add code here without a plan that decides what the package owns (a `Landing` door)
