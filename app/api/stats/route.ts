import { NextRequest } from "next/server";
import { getStats } from "@/lib/velov";
import { ACCOUNT_CHANGED, errorResponse, getSession, jsonResponse, readsOtherAccount, type Session } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(request: NextRequest) {
  let session: Session | null = null;
  try {
    session = await getSession(request);
    if (!session) return jsonResponse({ error: "Connectez-vous pour retrouver vos statistiques.", code: "expired" }, null, 401);
    if (await readsOtherAccount(request, session)) return jsonResponse({ error: ACCOUNT_CHANGED, code: "local.account.changed" }, session, 409);
    const forgottenAt = Number(request.nextUrl.searchParams.get("after"));
    return jsonResponse(await getStats(session, Number.isSafeInteger(forgottenAt) ? forgottenAt : 0), session);
  } catch (error) { return errorResponse(error, session); }
}
