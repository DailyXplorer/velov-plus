import { NextRequest } from "next/server";
import { readJsonBody, requireSameOrigin } from "@/lib/auth-protocol";
import { promoBodySchema } from "@/lib/promo-models";
import { consumePromoCode } from "@/lib/velov";
import { ACCOUNT_CHANGED, beforeSend, errorResponse, getSession, jsonResponse, sameAccount, type Session } from "@/lib/session";
import { once } from "@/lib/once";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;
export const POST = once(async (request: NextRequest) => {
  let session: Session | null = null;
  try {
    requireSameOrigin(request);
    const body = promoBodySchema.safeParse(await readJsonBody(request));
    if (!body.success) return jsonResponse({ error: "Cet échange n’est pas valide.", code: "invalid" }, null, 400);
    session = await beforeSend(() => getSession(request));
    if (!session) return jsonResponse({ error: "Connectez-vous pour échanger vos points.", code: "expired" }, null, 401);
    if (!await sameAccount(request, session)) return jsonResponse({ error: ACCOUNT_CHANGED, code: "local.account.changed" }, session, 409);
    return jsonResponse(await consumePromoCode(session, body.data.expectedCost), session);
  } catch (error) { return errorResponse(error, session); }
});
