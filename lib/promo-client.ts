import { ACCOUNT_HEADER, onceHeader } from "./operations.ts";
import { networkFailure, routeFailure } from "./outcome.ts";
import { type PromoResult, promoResultSchema } from "./promo-models.ts";
import { type InvitationResult, invitationResultSchema } from "./second-ride.ts";

const post = (url: string, account: string, body: object, timeout: number, send: typeof fetch) =>
  send(url, { method: "POST", headers: { "Content-Type": "application/json", [ACCOUNT_HEADER]: account, ...onceHeader() }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) });

export async function sendPromoCode(account: string, expectedCost: number, send: typeof fetch = fetch): Promise<PromoResult> {
  const startedAt = Date.now();
  try {
    const response = await post("/api/account/promocode", account, { expectedCost }, 40_000, send);
    const data: unknown = await response.json().catch(() => null);
    const parsed = promoResultSchema.safeParse(data);
    return parsed.success ? parsed.data : { ...routeFailure(response.status, data, "La réponse de Vélo’v n’a pas pu être lue. Vos points ont peut-\u2060être été débités."), promoCode: null };
  } catch (error) {
    return { ...networkFailure("Vélo’v ne répond pas. Vos points ont peut-\u2060être été débités.", error, startedAt), promoCode: null };
  }
}

export async function sendInvitation(account: string, code: string, send: typeof fetch = fetch): Promise<InvitationResult> {
  const startedAt = Date.now();
  try {
    const response = await post("/api/account/invitation", account, { code }, 60_000, send);
    const data: unknown = await response.json().catch(() => null);
    const parsed = invitationResultSchema.safeParse(data);
    return parsed.success ? parsed.data : { ...routeFailure(response.status, data, "La réponse de Vélo’v n’a pas pu être lue. Votre invitation a peut-\u2060être été utilisée."), converted: false };
  } catch (error) {
    return { ...networkFailure("Vélo’v ne répond pas. Votre invitation a peut-\u2060être été utilisée.", error, startedAt), converted: false };
  }
}
