import { z } from "zod";
import { type Outcome, formatCountSans, outcomeSchema } from "./models.ts";
import { isUncertain } from "./outcome.ts";
import type { SavedPromo } from "./promo-storage.ts";

export const invitationSchema = z.object({
  riding: z.boolean(), ready: z.boolean(), ticket: z.boolean(), cost: z.number().int().nonnegative().nullable(), balance: z.number().nullable()
});
export type InvitationStatus = z.infer<typeof invitationSchema>;
export const invitationBodySchema = z.object({ code: z.string().min(1).max(200).regex(/^[^\p{Cc}]+$/u) }).strict();
export const invitationResultSchema = outcomeSchema.extend({ converted: z.boolean() });
export type InvitationResult = z.infer<typeof invitationResultSchema>;

export type Pass =
  | { kind: "ready"; ticket: boolean }
  | { kind: "code"; code: string }
  | { kind: "points"; cost: number }
  | { kind: "short"; missing: number }
  | { kind: "held" }
  | { kind: "closed" };

export function passFor(status: InvitationStatus, codes: SavedPromo[] | null, unconfirmed: boolean, refused: readonly string[] = []): Pass | null {
  if (!status.riding) return null;
  if (status.ready) return { kind: "ready", ticket: status.ticket };
  if (codes === null) return { kind: "closed" };
  const next = codes.find(({ code }) => !refused.includes(code));
  if (next) return { kind: "code", code: next.code };
  if (unconfirmed) return { kind: "held" };
  if (status.cost === null || status.balance === null) return { kind: "closed" };
  return status.balance >= status.cost ? { kind: "points", cost: status.cost } : { kind: "short", missing: status.cost - status.balance };
}

export function refusedInvitation(outcome: Outcome): "code" | "other" | null {
  if (outcome.ok || isUncertain(outcome) || !outcome.code) return null;
  if (outcome.code === "local.invitation.code") return "code";
  if (outcome.code === "local.invitation.refused" || outcome.code === "local.invitation.price") return "other";
  return outcome.httpStatus >= 400 && ![401, 403, 429].includes(outcome.httpStatus) && !outcome.code.startsWith("local.") ? "other" : null;
}

export const canConfirm = (pass: Pass) => pass.kind === "ready" || pass.kind === "code" || pass.kind === "points";

export function passNote(pass: Pass): string {
  const uses = pass.kind === "points" ? `utilisera une invitation à ${formatCountSans(pass.cost)}\u00a0points` : pass.kind === "ready" && !pass.ticket ? "sera votre second trajet" : "utilisera votre invitation";
  return `Vous avez déjà un trajet en cours\u00a0: ce vélo ${uses}.`;
}
