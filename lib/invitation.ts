import { z } from "zod";
import { type Auth, BASE, BROWSER_AGENT, MAYBE_SENT, UNCONFIRMED, accountCall, answer, lenient, refusal } from "./cyclocity.ts";
import { INVITATION_BADGE, INVITATION_BADGE_TYPE, INVITATION_OFFER, PROCESS_MEDIA_TYPE, SINGLE_RIDE_OFFERS, TICKET_PROCESS } from "./guesses.ts";
import type { Outcome } from "./models.ts";
import { isUncertain } from "./outcome.ts";
import type { InvitationResult } from "./second-ride.ts";
import { sendWrite } from "./write-transport.ts";

type Plan = { id?: string; isLocked?: boolean; periods?: { offerId?: number }[] };
type Ride = { subscriptionId?: string | null };

const offerOf = (plan: Plan) => plan.periods?.at(-1)?.offerId ?? 0;
const isInvitation = (plan: Plan) => offerOf(plan) === INVITATION_OFFER;
const usable = (plan: Plan) => Boolean(plan.id) && !plan.isLocked && (plan.periods?.length ?? 0) > 0;
export const invitationsLast = <T extends Plan>(plans: T[]): T | null => plans.find((plan) => !isInvitation(plan)) ?? plans[0] ?? null;

export function mainPlan<T extends Plan>(plans: T[]): T | null {
  return invitationsLast(plans.filter(usable));
}

export const mayBeSpent = (plan: Plan) => usable(plan) && SINGLE_RIDE_OFFERS.includes(offerOf(plan));

export function secondRide({ current, future, ongoing, finished }: { current: Plan[]; future: Plan[]; ongoing: Ride[]; finished: Ride[] }) {
  const busy = new Set(ongoing.map((ride) => ride.subscriptionId ?? mainPlan(current)?.id));
  const spent = new Set(finished.map((ride) => ride.subscriptionId));
  const free = current.filter((plan) => usable(plan) && !busy.has(plan.id) && !(mayBeSpent(plan) && spent.has(plan.id)));
  const pending = future.some((plan) => usable(plan) && isInvitation(plan));
  return { subscriptionId: invitationsLast(free)?.id ?? null, pending, ready: free.length > 0 || pending, ticket: free.some(isInvitation) || pending };
}

function parisTime(now: number) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris", dateStyle: "short", timeStyle: "medium" }).format(now).replace(" ", "T");
}

const REFUSED = "Vélo’v n’a pas accepté cette invitation. Elle reste enregistrée.";
const NOT_ABOUT_THE_CODE = new Set([401, 403, 408, 429]);
const quote = z.object({ offerId: z.number(), finalPrice: z.number() });

export async function quoteInvitation({ code, ...auth }: Auth & { code: string }, send: typeof fetch = sendWrite, now = Date.now()): Promise<Outcome | null> {
  const response = await send(`${BASE}/offers/${INVITATION_OFFER}/supplements/badges/${INVITATION_BADGE}/packages`, {
    method: "POST", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Taknv1 ${auth.token}`, Identity: auth.identity, "Content-Type": "application/json", "User-Agent": BROWSER_AGENT },
    body: JSON.stringify({ supplements: [], promocode: code, subscriptionStart: parisTime(now), birthDate: null, paymentMethod: "CB", deliveryType: null, bikeModelId: null, renewal: false })
  });
  const reply = await answer(response);
  if (response.status >= 400 && response.status < 500 && !NOT_ABOUT_THE_CODE.has(response.status) && reply.code) return { ...refusal("local.invitation.code", REFUSED), detail: [reply.code, reply.detail].filter(Boolean).join(" · ") };
  if (!response.ok) throw new Error(`quote ${response.status}`);
  const price = quote.parse(reply.value);
  if (price.offerId === INVITATION_OFFER && price.finalPrice === 0) return null;
  return { ...refusal("local.invitation.price", "Vélo’v demande un paiement pour cette invitation. Rien n’a été payé et elle reste enregistrée."), detail: `offre ${price.offerId} · prix ${price.finalPrice}` };
}

const processReply = z.object({ inError: z.boolean(), toResume: lenient(z.boolean()), error: lenient(z.object({ message: lenient(z.string()) })) });
const accepted = (value: unknown) => { const reply = processReply.safeParse(value).data; return reply !== undefined && !reply.inError && reply.toResume !== true; };

export async function postInvitation({ code, ...auth }: Auth & { code: string }, send: typeof fetch = sendWrite, now = Date.now()): Promise<Outcome> {
  const { outcome, value } = await accountCall(`${BASE}/accounts/${encodeURIComponent(auth.accountId)}/processes`, {
    method: "POST", headers: { "Content-Type": PROCESS_MEDIA_TYPE, Accept: PROCESS_MEDIA_TYPE },
    body: JSON.stringify({
      type: TICKET_PROCESS,
      parameters: {
        platform: "MOBILE", badgeType: INVITATION_BADGE_TYPE, badgeId: `<[Format : java.lang.Long]>${INVITATION_BADGE}`, offerId: `<[Format : java.lang.Long]>${INVITATION_OFFER}`,
        startDate: `<[Format : java.util.Date]>${now}`, promocode: code,
        browserJavaEnabled: true, browserTimeZone: Math.round((now - Date.parse(`${parisTime(now)}Z`)) / 60_000), browserColorDepth: 32, browserScreenWidth: 390, browserScreenHeight: 844
      }
    })
  }, auth, send, { failed: REFUSED, maybe: MAYBE_SENT.ticket, proves: ({ value }) => accepted(value), unconfirmed: "Vélo’v n’a pas confirmé l’invitation. Elle a peut-\u2060être été utilisée." });
  const reply = processReply.safeParse(value).data;
  if (reply?.inError) return { ...refusal("local.invitation.refused", REFUSED), detail: reply.error?.message ?? null };
  if (reply?.toResume) return refusal("local.invitation.resume", "Vélo’v demande une étape de plus, à faire dans l’app Vélo’v. Votre invitation reste enregistrée.");
  return outcome;
}

const LISTED_AFTER = [0, 1_000, 2_000, 3_000];

export async function completeInvitation(post: () => Promise<Outcome>, listed: () => Promise<boolean>, wait: (ms: number) => Promise<unknown> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))): Promise<InvitationResult> {
  const outcome = await post();
  const unsure = outcome.ok || isUncertain(outcome);
  for (const ms of unsure ? LISTED_AFTER : outcome.code === "local.invitation.refused" ? [0] : []) {
    if (ms) await wait(ms);
    if (await listed().catch(() => false)) return { ...outcome, ok: true, code: null, message: null, converted: true };
  }
  if (!outcome.ok) return { ...outcome, converted: false };
  return { ...outcome, ok: false, code: UNCONFIRMED, message: "Vélo’v n’a pas encore créé votre ticket. Votre invitation a peut-\u2060être été utilisée.", converted: false };
}
