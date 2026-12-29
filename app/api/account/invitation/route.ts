import { NextRequest } from "next/server";
import { readJsonBody, requireSameOrigin } from "@/lib/auth-protocol";
import { invitationBodySchema } from "@/lib/second-ride";
import { getInvitation, spendInvitation } from "@/lib/velov";
import { ACCOUNT_CHANGED, beforeSend, errorResponse, getSession, jsonResponse, readsOtherAccount, sameAccount, type Session } from "@/lib/session";
import { once } from "@/lib/once";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(request: NextRequest) {
  let session: Session | null = null;
  try {
    session = await getSession(request);
    if (!session) return jsonResponse({ error: "Connectez-vous pour retrouver votre compte.", code: "expired" }, null, 401);
    if (await readsOtherAccount(request, session)) return jsonResponse({ error: ACCOUNT_CHANGED, code: "local.account.changed" }, session, 409);
    return jsonResponse(await getInvitation(session), session);
  } catch (error) { return errorResponse(error, session); }
}
export const POST = once(async (request: NextRequest) => {
  let session: Session | null = null;
  try {
    requireSameOrigin(request);
    const body = invitationBodySchema.safeParse(await readJsonBody(request));
    if (!body.success) return jsonResponse({ error: "Cette invitation n’est pas valide.", code: "invalid" }, null, 400);
    session = await beforeSend(() => getSession(request));
    if (!session) return jsonResponse({ error: "Connectez-vous pour utiliser une invitation.", code: "expired" }, null, 401);
    if (!await sameAccount(request, session)) return jsonResponse({ error: ACCOUNT_CHANGED, code: "local.account.changed" }, session, 409);
    return jsonResponse(await spendInvitation(session, body.data.code), session);
  } catch (error) { return errorResponse(error, session); }
});
