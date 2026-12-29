import { NextRequest } from "next/server";
import { requireSameOrigin } from "@/lib/auth-protocol";
import { setFavorite } from "@/lib/velov";
import { ACCOUNT_CHANGED, beforeSend, errorResponse, getSession, jsonResponse, sameAccount, type Session } from "@/lib/session";
import { once } from "@/lib/once";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;
type Context = { params: Promise<{ number: string }> };

async function bookmark(request: NextRequest, { params }: Context, on: boolean) {
  let session: Session | null = null;
  try {
    requireSameOrigin(request);
    const { number } = await params;
    if (!/^\d{1,9}$/.test(number) || Number(number) <= 0) return jsonResponse({ error: "Ce numéro de station n’est pas valide.", code: "invalid" }, null, 400);
    session = await beforeSend(() => getSession(request));
    if (!session) return jsonResponse({ error: "Connectez-vous pour modifier vos favoris.", code: "expired" }, null, 401);
    if (!await sameAccount(request, session)) return jsonResponse({ error: ACCOUNT_CHANGED, code: "local.account.changed" }, session, 409);
    return jsonResponse(await setFavorite(session, Number(number), on), session);
  } catch (error) { return errorResponse(error, session); }
}

export const POST = once((request: NextRequest, context: Context) => bookmark(request, context, true));
export const DELETE = once((request: NextRequest, context: Context) => bookmark(request, context, false));
