"use client";

import { useEffect, useRef, useState } from "react";
import type { Outcome } from "@/lib/models";
import { ACCOUNT_HEADER, blockedMessage, runOnce, settleHeld } from "@/lib/operations";
import { SESSION_RENEWED, isUncertain } from "@/lib/outcome";
import { sendInvitation, sendPromoCode } from "@/lib/promo-client";
import type { PromoResult } from "@/lib/promo-models";
import { deferPromoCode, preparePromoStorage, promoKey, readPromoCodes, removePromoCode, savePromoCode, type SavedPromo } from "@/lib/promo-storage";
import { type InvitationResult, type InvitationStatus, type Pass, invitationSchema, passFor, refusedInvitation } from "@/lib/second-ride";
import { sessionGate } from "@/lib/session-gate";
import { ApiError, accountJson } from "./get-json";
import { operations, useOperation } from "./operations";

export type Prepared = { ready: true } | { ready: false; failure: Outcome | null; notice: string | null };
const stopped: Prepared = { ready: false, failure: null, notice: null };

export function useSecondRide({ digest, wanted, onSpent, recheck }: { digest: string | null; wanted: boolean; onSpent: () => void; recheck: () => Promise<unknown> }) {
  const inviteKey = `invite:${digest}`;
  const ticketKey = `ticket:${digest}`;
  const storageKey = promoKey(digest ?? "");
  const inviting = useOperation(digest ? inviteKey : null);
  const converting = useOperation(digest ? ticketKey : null);
  const [status, setStatus] = useState<InvitationStatus | null>(null);
  const [codes, setCodes] = useState<SavedPromo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [refused, setRefused] = useState<string[]>([]);
  const [noPurchase, setNoPurchase] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (wanted && digest) void load(); }, [wanted, digest]);

  const offer = wanted && status ? passFor(status, codes, inviting?.status === "uncertain", refused) : null;
  const pass: Pass | null = noPurchase && offer?.kind === "points" ? { kind: "closed" } : offer;
  const unsure = wanted && status?.riding === true && converting?.status === "uncertain" ? converting.outcome : null;

  function readCodes() {
    try { setCodes(readPromoCodes(localStorage, storageKey)); } catch { setCodes(null); }
  }

  async function load(): Promise<void> {
    if (!digest) return;
    const stamp = sessionGate.stamp();
    const live = () => stamp.live() && mounted.current;
    setLoading(true);
    try {
      const next = await accountJson("/api/account/invitation", invitationSchema, "", { [ACCOUNT_HEADER]: digest });
      if (!live()) return;
      await settleHeld(operations, ticketKey, async (held) => {
        if (!next.ticket) return "unchanged";
        forget(String(held.meta.code));
        return "applied";
      });
      readCodes();
      setStatus(next);
      setFailed(false);
    } catch (error) {
      if (live() && error instanceof ApiError && error.status === 401) await recheck();
      if (!live()) return;
      setStatus(null);
      setFailed(true);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }

  function forget(code: string) {
    try { removePromoCode(localStorage, storageKey, code); } catch {}
  }

  async function obtain(cost: number) {
    return runOnce(operations, inviteKey, async (): Promise<PromoResult> => {
      const saved = readPromoCodes(localStorage, storageKey).find((entry) => !refused.includes(entry.code));
      if (saved) return { ok: true, httpStatus: 200, transactionState: null, code: null, message: null, detail: null, promoCode: saved.code };
      return sendPromoCode(digest!, cost);
    }, { keep: true, meta: { cost, balance: status?.balance ?? -1, sentAt: Date.now() } });
  }

  async function convert(code: string, kept: boolean) {
    return runOnce(operations, ticketKey, async (): Promise<InvitationResult | Outcome> => {
      if (kept && !readPromoCodes(localStorage, storageKey).some((entry) => entry.code === code)) return { ok: false, httpStatus: 0, transactionState: null, code: "local.invitation.gone", message: "Cette invitation a déjà été utilisée. Réessayez.", detail: null };
      const answer = await sendInvitation(digest!, code);
      if (answer.ok && answer.converted) forget(code);
      const refusal = refusedInvitation(answer);
      if (refusal) {
        setRefused((codes) => [...codes, code]);
        if (refusal === "other") setNoPurchase(true);
        try { deferPromoCode(localStorage, storageKey, code); } catch {}
      }
      return answer;
    }, { keep: true, meta: { code, sentAt: Date.now() } });
  }

  async function steps(chosen: Pass): Promise<Prepared> {
    const stamp = sessionGate.stamp();
    const live = () => stamp.live() && mounted.current;
    const stop = async (failure: Outcome | null, notice: string | null = null): Promise<Prepared> => {
      if (failure?.httpStatus === 401) await recheck();
      if (!live()) return stopped;
      return { ready: false, failure: failure?.code === "expired" ? { ...failure, message: SESSION_RENEWED } : failure, notice };
    };
    let code = chosen.kind === "code" ? chosen.code : null;
    let kept = true;
    if (chosen.kind === "points") {
      try { preparePromoStorage(localStorage, storageKey); }
      catch { return stop(null, "Ce navigateur ne peut pas enregistrer votre invitation. Vos points n’ont pas été utilisés."); }
      const outcome = await obtain(chosen.cost);
      if (typeof outcome === "string") return live() ? stop(null, blockedMessage(outcome, operations.get(inviteKey) !== null)) : stopped;
      code = "promoCode" in outcome ? outcome.promoCode : null;
      if (code) try { savePromoCode(localStorage, storageKey, code); } catch { kept = false; }
      if (!live()) return stopped;
      if (outcome.ok || isUncertain(outcome)) onSpent();
      readCodes();
      if (!outcome.ok || !code) return stop(outcome);
    }
    if (code) {
      const result = await convert(code, kept);
      if (!live()) return stopped;
      readCodes();
      const lost = kept ? null : `Notez votre code ${code} : ce navigateur ne peut pas le garder.`;
      if (typeof result === "string") return stop(null, lost ?? blockedMessage(result, operations.get(ticketKey) !== null));
      if (!result.ok) {
        if (chosen.kind === "points" && !isUncertain(result)) setNoPurchase(true);
        return stop(result, lost);
      }
      setStatus((current) => current && { ...current, ready: true, ticket: true });
    }
    return { ready: true };
  }

  async function prepare(chosen: Pass): Promise<Prepared> {
    setWorking(true);
    try { return await steps(chosen); }
    finally { if (mounted.current) setWorking(false); }
  }

  return { pass, unsure, failed: wanted && failed, loading: wanted && (loading || !status && !failed), working, load, prepare };
}
