"use client";

import { useEffect, useId, useState } from "react";
import { CopyIcon, TicketIcon, XIcon } from "./icons";
import { promoResultSchema, type PromoResult } from "@/lib/promo-models";
import { preparePromoStorage, promoStorageKey, readPromoCodes, savePromoCode, unseenPromo, type SavedPromo } from "@/lib/promo-storage";
import { formatCountSans } from "@/lib/models";
import { UNCERTAIN, isUncertain, networkFailure, routeFailure } from "@/lib/outcome";
import { toaster } from "@/lib/toast";
import { ACCOUNT_HEADER, DEBIT_SLACK, type Verification, blockedMessage, inviteDebit, inviteSentAt, retryVerified, rewardsHistorySchema, runOnce, verificationOf } from "@/lib/operations";
import { accountJson } from "./get-json";
import { sessionGate } from "@/lib/session-gate";
import { operations, useAccountKey, useOperation, useSending } from "./operations";
import { Button, Modal } from "./ui";

const storageWarning = "Ce navigateur ne peut pas garder le code. Copiez-le maintenant.";

export function InviteFriend({ cost, balance, account, onChanged }: { onChanged: () => void; cost: number | null; balance: number | null; account: string }) {
  const titleId = useId();
  const digest = useAccountKey(account);
  const operationKey = digest ? `invite:${digest}` : null;
  const operation = useOperation(operationKey);
  const sendingHere = useSending();
  const [storageKey, setStorageKey] = useState<string | null>(null);
  const [codes, setCodes] = useState<SavedPromo[]>([]);
  const [warning, setWarning] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [outcome, setOutcome] = useState<PromoResult | null>(null);
  const [checked, setVerification] = useState<Verification | null>(null);
  const verification = verificationOf(operation, checked);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void promoStorageKey(account).then((key) => {
      const existing = readPromoCodes(localStorage, key);
      if (active) { setCodes(existing); setStorageKey(key); }
    }).catch(() => { if (active) setWarning("Les codes enregistrés sur ce navigateur n’ont pas pu être lus."); });
    return () => { active = false; };
  }, [account]);

  const idle = operation === null;
  useEffect(() => {
    if (!idle || !storageKey) return;
    const received = receivedElsewhere(storageKey);
    if (!received) return;
    setOutcome(received);
    if (!asking) onChanged();
  }, [idle, storageKey]);

  function receivedElsewhere(key: string): PromoResult | null {
    try {
      const saved = readPromoCodes(localStorage, key);
      const unseen = unseenPromo(codes, saved);
      if (!unseen) return null;
      setCodes(saved);
      return { ok: true, httpStatus: 200, transactionState: null, code: null, message: null, detail: null, promoCode: unseen.code };
    } catch { return null; }
  }

  async function confirm() {
    if (cost === null || !storageKey || !operationKey || !digest) return;
    try { preparePromoStorage(localStorage, storageKey); }
    catch { setWarning("Ce navigateur ne peut pas enregistrer le code. Vos points n’ont pas été utilisés."); return; }
    setOutcome(null);
    setWarning(null);
    setVerification(null);
    const stamp = sessionGate.stamp();
    const result = await runOnce(operations, operationKey, async (): Promise<PromoResult> => {
      const received = receivedElsewhere(storageKey);
      if (received) return received;
      const startedAt = Date.now();
      try {
        const response = await fetch("/api/account/promocode", { method: "POST", headers: { "Content-Type": "application/json", [ACCOUNT_HEADER]: digest }, body: JSON.stringify({ expectedCost: cost }), signal: AbortSignal.timeout(40_000) });
        const data: unknown = await response.json().catch(() => null);
        const parsed = promoResultSchema.safeParse(data);
        const answer: PromoResult = parsed.success ? parsed.data : { ...routeFailure(response.status, data, "La réponse de Vélo’v n’a pas pu être lue. Vos points ont peut-\u2060être été débités."), promoCode: null };
        if (answer.promoCode) {
          const saved = { code: answer.promoCode, createdAt: new Date().toISOString() };
          setCodes((current) => current.some((item) => item.code === saved.code) ? current : [...current, saved]);
          try { setCodes(savePromoCode(localStorage, storageKey, answer.promoCode)); }
          catch { setWarning(storageWarning); }
        }
        return answer;
      } catch (error) {
        return { ...networkFailure("Vélo’v ne répond pas. Vos points ont peut-\u2060être été débités.", error, startedAt), promoCode: null };
      }
    }, { keep: true, meta: { cost, balance: balance ?? -1, sentAt: Date.now() } });
    if (!stamp.live()) return;
    if (typeof result === "string") { const message = blockedMessage(result, operations.get(operationKey) !== null); if (message) setWarning(message); return; }
    setOutcome({ promoCode: null, ...result });
  }

  async function verify() {
    if (!operation || operation.status !== "uncertain" || !operationKey || !digest) return;
    const held = operation;
    const sentAt = inviteSentAt(held);
    setVerification({ id: held.id, kind: "checking" });
    try {
      const history = await accountJson(`/api/account/rewards?since=${sentAt - DEBIT_SLACK}`, rewardsHistorySchema, "Votre historique de points n’a pas pu être lu.", { [ACCOUNT_HEADER]: digest });
      const check = inviteDebit({ sentAt, at: held.at, cost: Number(held.meta.cost) }, history, Date.now());
      if (check === "debited") await operations.clear(operationKey, held.id);
      setVerification({ id: held.id, kind: check });
    } catch {
      setVerification({ id: held.id, kind: "failed" });
    }
  }

  async function retry() {
    if (!operationKey) return;
    const samePrice = cost !== null && cost === heldCost;
    await retryVerified(operations, operationKey, verification, async () => { if (samePrice) await confirm(); });
  }

  function close() {
    if (operations.sending()) return;
    setAsking(false);
    if (outcome || checked) onChanged();
    setVerification(null);
  }

  function open() {
    if (!operation) setOutcome(null);
    setVerification(null);
    setAsking(true);
  }

  async function copy(code: string) {
    try { await navigator.clipboard.writeText(code); setCopied(code); }
    catch { toaster.show("Le code n’a pas pu être copié. Sélectionnez-le pour le copier vous-même."); }
  }
  const pending = operation?.status === "sending";
  const blocked = pending && sendingHere;
  const uncertain = operation?.status === "uncertain" ? operation.outcome : null;
  const shown = uncertain ?? outcome;
  const settled = shown !== null && (shown.ok || isUncertain(shown)) || verification?.kind === "debited";
  const heldCost = operation && Number.isSafeInteger(Number(operation.meta.cost)) ? Number(operation.meta.cost) : null;
  const shownCost = heldCost ?? cost;
  const costText = shownCost !== null ? formatCountSans(shownCost) : "—";
  const canObtain = cost !== null && storageKey !== null && operationKey !== null && balance !== null && balance >= cost && Number.isSafeInteger(cost) && cost >= 0;
  const codeList = codes.length ? <div className="promo-codes"><p className="metric-label">Code à transmettre à votre ami</p>{codes.map((entry) => <div className="promo-code" key={entry.code}><code>{entry.code}</code><Button variant="secondary" onClick={() => void copy(entry.code)}><CopyIcon size={16} aria-hidden="true"/>{copied === entry.code ? "Copié" : "Copier"}</Button></div>)}<small className="soon-note">{codes.length > 1 ? "Ces codes sont enregistrés sur ce navigateur." : "Ce code est enregistré sur ce navigateur."}</small></div> : null;
  return <>
    <div className="soon-row invite-row">
      <div><span className="metric-label">Inviter un ami</span><p>Échangez vos points contre un code à offrir à un ami.</p>{cost === null ? <small className="soon-note">L’offre est momentanément indisponible.</small> : null}{cost !== null && balance !== null && balance < cost ? <small className="soon-note">Il vous manque {formatCountSans(cost - balance)} points.</small> : null}</div>
      <Button variant="secondary" disabled={!operation && !canObtain} onClick={open}><TicketIcon size={17} weight="light" aria-hidden="true"/>{codes.length ? "Obtenir un autre code" : "Obtenir un code"}</Button>
    </div>
    {codeList}
    {!asking && warning ? <p className="form-error" role="alert">{warning}</p> : null}
    {asking ? <Modal titleId={titleId} onClose={close}>
      <div className="modal-heading"><h2 id={titleId}>{shown?.ok ? "Votre code" : "Obtenir un code ?"}</h2><button className="icon-button" disabled={blocked} aria-label="Fermer" onClick={close}><XIcon size={20}/></button></div>
      {shown?.ok ? null : <p>{costText} points sont débités dès la création du code, même s’il n’est jamais utilisé.</p>}
      {verification?.kind === "debited" ? <p className="form-error" role="status">Vos points ont été débités, mais aucun code n’a été reçu. Contactez le service client pour le récupérer.</p>
        : shown ? <><p className={shown.ok ? "write-done" : "form-error"} role="status">{shown.ok ? "Votre code est prêt. Copiez-le pour l’envoyer à votre ami." : shown.message}</p>{isUncertain(shown) ? <p className="uncertain-note">{UNCERTAIN}</p> : null}{codeList}</> : null}
      {verification?.kind === "not-debited" ? <p className="soon-note" role="status">Votre historique complet ne montre aucun débit de {costText} points depuis la demande.</p> : null}
      {verification?.kind === "unknown" ? <p className="soon-note" role="status">Votre historique de points ne permet pas encore d’exclure un débit. Vérifiez de nouveau dans quelques minutes ou écrivez au service client.</p> : null}
      {verification?.kind === "failed" ? <p className="form-error" role="alert">Votre historique de points n’a pas pu être lu. Réessayez dans un instant.</p> : null}
      {uncertain || verification?.kind === "debited" ? <a className="text-link" href="#account">Écrire au service client</a> : null}
      {warning ? <p className="form-error" role="alert">{warning}</p> : null}
      <div className="modal-actions">
        <Button variant="ghost" disabled={blocked} onClick={close}>{settled ? "Fermer" : "Annuler"}</Button>
        {uncertain && verification?.kind === "not-debited" ? <Button onClick={() => void retry()}>Je n’ai pas été débité, réessayer</Button>
          : uncertain ? <Button variant="secondary" pending={verification?.kind === "checking"} onClick={() => void verify()}>Vérifier mes points</Button>
          : !settled ? <Button pending={pending} disabled={!canObtain} onClick={() => void confirm()}>Confirmer</Button> : null}
      </div>
    </Modal> : null}
  </>;
}
