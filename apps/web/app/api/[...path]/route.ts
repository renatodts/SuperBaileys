import { forward } from '../../../lib/proxy';

// Browsers reach the api only through here (AD-017): one origin, first-party cookie, api port
// unpublished. Responses stream, so Server-Sent Events pass through (AD-016).
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path: string[] }> };

const handle = async (req: Request, ctx: Ctx) =>
  forward(req, (await ctx.params).path, process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:3001');

export const GET = handle;
export const POST = handle;
// 05-accounts criterion 35 (break H3): the account screens use PATCH, PUT and DELETE.
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
