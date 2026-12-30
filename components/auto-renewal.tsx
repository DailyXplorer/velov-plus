"use client";

import { useId, useState } from "react";
import { z } from "zod";
import { autoRenewalResultSchema, type AutoRenewalResult } from "@/lib/renewal-models";
import type { Outcome } from "@/lib/models";
import { UNCERTAIN, UNVERIFIED, isUncertain, networkFailure } from "@/lib/outcome";
import { ACCOUNT_HEADER, blockedMessage, runOnce, settleHeld, onceHeader } from "@/lib/operations";
import { sessionGate } from "@/lib/session-gate";
import { renewalCheck } from "@/lib/checks";
import { readDashboard } from "./get-json";
import { operations, useAccountKey, useOperation, useSending, useSettledPause } from "./operations";
import { XIcon } from "./icons";
import { Button, Modal } from "./ui";

const errorSchema = z.object({ error: z.string(), code: z.string().optional() });
const failed = (status: number, code: string, message: string): AutoRenewalResult => ({ ok: false, httpStatus: status, code, message, detail: message, transactionState: null, autoRenewal: null, autoRenewalAllowed: false, verified: false });

export function AutoRenewal({ subscriptionId, account, value, allowed, onChanged }: { subscriptionId: string | null; account: string; value: boolean | null; allowed: boolean; onChanged: (value: boolean | null, allowed: boolean) => void }) {
  const digest = useAccountKey(account);
  const operationKey = digest && subscriptionId ? `renewal:${digest}:${subscriptionId}` : null;
  const operation = useOperation(operationKey);
  const sendingHere = useSending();
  const [question, setQuestion] = useState<{ from: boolean | null } | null>(null);
  const asking = question !== null && (operation !== null || question.from === value);
  if (question && !asking) setQuestion(null);
  const [refusal, setFailure] = useState<Outcome | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [unverified, setUnverified] = useState(false);
  const titleId = useId();
  const next = operation ? operation.meta.wanted === 1 : !value;
  const pending = operation?.status === "sending";
  const uncertain = operation?.status === "uncertain";
  const justSettled = useSettledPause(operation && uncertain ? operation.id : null);
  const failure = operation?.outcome ?? refusal;

  async function confirm() {
    if (!operationKey || !subscriptionId || !digest || justSettled()) return;
    setFailure(null);
    setNotice(null);
    const stamp = sessionGate.stamp();
    const outcome = await runOnce(operations, operationKey, async (): Promise<AutoRenewalResult> => {
      const startedAt = Date.now();
      try {
        const response = await fetch("/api/account/auto-renewal", { method: "PATCH", headers: { "Content-Type": "application/json", [ACCOUNT_HEADER]: digest, ...onceHeader() }, body: JSON.stringify({ subscriptionId, autoRenewal: next }), signal: AbortSignal.timeout(40_000) });
        const data: unknown = await response.json().catch(() => null);
        const parsed = autoRenewalResultSchema.safeParse(data);
        const error = errorSchema.safeParse(data);
        return response.ok && parsed.success ? parsed.data : failed(response.status, error.success ? error.data.code ?? "unavailable" : "local.unreadable", error.success ? error.data.error : "La réponse de Vélo’v n’a pas pu être lue. La modification a peut-\u2060être été prise en compte.");
      } catch (error) {
        return { ...networkFailure("Vélo’v ne répond pas. La modification a peut-\u2060être été prise en compte.", error, startedAt), autoRenewal: null, autoRenewalAllowed: false, verified: false };
      }
    }, { keep: true, meta: { wanted: next ? 1 : 0 } });
    if (!stamp.live()) return;
    if (typeof outcome === "string") { const message = blockedMessage(outcome, operations.get(operationKey) !== null); if (message) setNotice(message); return; }
    if (!outcome.ok) { if (isUncertain(outcome)) await resolve(false); else setFailure(outcome); return; }
    const { autoRenewal, autoRenewalAllowed } = { autoRenewal: null, autoRenewalAllowed: false, ...outcome };
    setQuestion(null);
    onChanged(autoRenewal, autoRenewalAllowed);
  }

  async function resolve(asked = true) {
    if (!operationKey || !subscriptionId || checking) return;
    const wanted = operations.get(operationKey)?.meta.wanted === 1;
    const stamp = sessionGate.stamp();
    setUnverified(false);
    setChecking(true);
    const settled = await settleHeld(operations, operationKey, async (held) => renewalCheck(await readDashboard(digest), subscriptionId, held.meta.wanted === 1));
    setChecking(false);
    if (!stamp.live()) return;
    if (settled?.kind === "refused") setFailure(settled.outcome);
    else if (settled?.kind === "done") { setQuestion(null); onChanged(wanted, allowed); }
    else if (settled) setUnverified(asked);
  }

  function close() {
    if (!(pending && sendingHere) && !checking) setQuestion(null);
  }

  return <div className="setting-row renewal-setting">
    <div><span className="metric-label">Renouvellement automatique</span><strong className="setting-value">{value === null ? "Indisponible pour le moment" : value ? "Activé" : "Désactivé"}</strong></div>
    {allowed && subscriptionId && value !== null ? <button type="button" role="switch" className="switch" aria-checked={value} aria-label="Renouvellement automatique" onClick={() => { setFailure(null); setNotice(null); setUnverified(false); setQuestion({ from: value }); }}/> : null}
    {asking ? <Modal titleId={titleId} onClose={close}>
      <div className="modal-heading">
        <h2 id={titleId}>{next ? "Activer le renouvellement automatique ?" : "Désactiver le renouvellement automatique ?"}</h2>
        <button className="icon-button" aria-label="Fermer" disabled={(pending && sendingHere) || checking} onClick={close}><XIcon size={20} weight="light"/></button>
      </div>
      {next ? <div className="write-question"><p>Votre abonnement sera renouvelé et facturé à son échéance.</p></div> : null}
      {failure ? <>
        <p className="form-error" role="alert">{failure.message}</p>
        {uncertain ? unverified ? <p className="uncertain-note" role="alert">{UNVERIFIED}</p> : <p className="uncertain-note">{UNCERTAIN}</p> : null}
      </> : null}
      {notice ? <p className="form-error" role="alert">{notice}</p> : null}
      <div className="modal-actions">{uncertain && failure ? <><Button variant="ghost" disabled={checking} onClick={close}>Fermer</Button><Button variant="secondary" pending={checking} onClick={() => void resolve()}>Vérifier</Button></>
        : <><Button variant="ghost" disabled={pending} onClick={close}>Annuler</Button><Button pending={pending} disabled={!operationKey} onClick={() => void confirm()}>Confirmer</Button></>}</div>
    </Modal> : null}
  </div>;
}
