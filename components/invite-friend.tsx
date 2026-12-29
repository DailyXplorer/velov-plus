"use client";

import { useEffect, useId, useState } from "react";
import { CopyIcon, TicketIcon, XIcon } from "./icons";
import { sendPromoCode } from "@/lib/promo-client";
import type { PromoResult } from "@/lib/promo-models";
import { preparePromoStorage, promoStorageKey, readPromoCodes, savePromoCode, unseenPromo, type SavedPromo } from "@/lib/promo-storage";
import { formatCountSans } from "@/lib/models";
import { UNCERTAIN, isUncertain } from "@/lib/outcome";
import { toaster } from "@/lib/toast";
import { ACCOUNT_HEADER, DEBIT_SLACK, type Verification, blockedMessage, inviteDebit, inviteSentAt, retryVerified, rewardsHistorySchema, runOnce, verificationOf } from "@/lib/operations";
import { accountJson } from "./get-json";
import { sessionGate } from "@/lib/session-gate";
import { operations, useAccountKey, useOperation, useSending, useSettledPause } from "./operations";
import { Button, Modal } from "./ui";

const storageWarning = "Ce navigateur ne peut pas garder votre invitation. Copiez son code maintenant.";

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
    }).catch(() => { if (active) setWarning("Les invitations enregistrées sur ce navigateur n’ont pas pu être lues."); });
    return () => { active = false; };
  }, [account]);

  const converting = useOperation(digest ? `ticket:${digest}` : null) !== null;
  useEffect(() => {
    if (converting || !storageKey) return;
    try { setCodes(readPromoCodes(localStorage, storageKey)); } catch {}
  }, [converting, storageKey]);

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
    catch { setWarning("Ce navigateur ne peut pas enregistrer votre invitation. Vos points n’ont pas été utilisés."); return; }
    setOutcome(null);
    setWarning(null);
    setVerification(null);
    const stamp = sessionGate.stamp();
    const result = await runOnce(operations, operationKey, async (): Promise<PromoResult> => {
      const received = receivedElsewhere(storageKey);
      if (received) return received;
      const answer = await sendPromoCode(digest, cost);
      if (answer.promoCode) {
        const saved = { code: answer.promoCode, createdAt: new Date().toISOString() };
        setCodes((current) => current.some((item) => item.code === saved.code) ? current : [...current, saved]);
        try { setCodes(savePromoCode(localStorage, storageKey, answer.promoCode)); }
        catch { setWarning(storageWarning); }
      }
      return answer;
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
    if (!operationKey || justSettled()) return;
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
  const justSettled = useSettledPause(operation?.status === "uncertain" ? `${operation.id}:${verification?.kind === "not-debited"}` : null);
  const blocked = pending && sendingHere;
  const uncertain = operation?.status === "uncertain" ? operation.outcome : null;
  const shown = uncertain ?? outcome;
  const settled = shown !== null && (shown.ok || isUncertain(shown)) || verification?.kind === "debited";
  const heldCost = operation && Number.isSafeInteger(Number(operation.meta.cost)) ? Number(operation.meta.cost) : null;
  const shownCost = heldCost ?? cost;
  const costText = shownCost !== null ? formatCountSans(shownCost) : "—";
  const canObtain = cost !== null && storageKey !== null && operationKey !== null && balance !== null && balance >= cost && Number.isSafeInteger(cost) && cost >= 0;
  const codeList = codes.length ? <div className="promo-codes"><p className="metric-label">{codes.length > 1 ? "Invitations en réserve" : "Invitation en réserve"}</p>{codes.map((entry) => <div className="promo-code" key={entry.code}><code>{entry.code}</code><Button variant="secondary" onClick={() => void copy(entry.code)}><CopyIcon size={16} aria-hidden="true"/>{copied === entry.code ? "Copié" : "Copier"}</Button></div>)}<small className="soon-note">{codes.length > 1 ? "Elles sont enregistrées" : "Elle est enregistrée"} sur ce navigateur. Prenez un second vélo pendant un trajet pour {codes.length > 1 ? "en utiliser une" : "l’utiliser"}.</small></div> : null;
  return <>
    <div className="soon-row invite-row">
      <div><span className="metric-label">Inviter un ami</span><p>Échangez vos points contre un second vélo pendant votre trajet.</p>{cost === null ? <small className="soon-note">L’offre est momentanément indisponible.</small> : null}{cost !== null && balance !== null && balance < cost ? <small className="soon-note">Il vous manque {formatCountSans(cost - balance)} points.</small> : null}</div>
      <Button variant="secondary" disabled={!operation && !canObtain} onClick={open}><TicketIcon size={17} weight="light" aria-hidden="true"/>{codes.length ? "Obtenir une autre invitation" : "Obtenir une invitation"}</Button>
    </div>
    {codeList}
    {!asking && warning ? <p className="form-error" role="alert">{warning}</p> : null}
    {asking ? <Modal titleId={titleId} onClose={close}>
      <div className="modal-heading"><h2 id={titleId}>{shown?.ok ? "Votre invitation" : "Obtenir une invitation ?"}</h2><button className="icon-button" disabled={blocked} aria-label="Fermer" onClick={close}><XIcon size={20}/></button></div>
      {shown?.ok ? null : <p>{costText} points sont débités tout de suite, même si l’invitation n’est jamais utilisée.</p>}
      {verification?.kind === "debited" ? <p className="form-error" role="status">Vos points ont été débités, mais aucune invitation n’a été reçue. Contactez le service client pour la récupérer.</p>
        : shown ? <><p className={shown.ok ? "write-done" : "form-error"} role="status">{shown.ok ? "Votre invitation est prête." : shown.message}</p>{isUncertain(shown) ? <p className="uncertain-note">{UNCERTAIN}</p> : null}{codeList}</> : null}
      {verification?.kind === "not-debited" ? <p className="soon-note" role="status">Votre historique complet ne montre aucun débit de {costText} points depuis la demande.</p> : null}
      {verification?.kind === "unknown" ? <p className="soon-note" role="status">Votre historique de points ne permet pas encore d’exclure un débit. Vérifiez de nouveau dans quelques minutes ou écrivez au service client.</p> : null}
      {verification?.kind === "failed" ? <p className="form-error" role="alert">Votre historique de points n’a pas pu être lu. Réessayez dans un instant.</p> : null}
      {uncertain || verification?.kind === "debited" ? <a className="text-link" href="#account">Écrire au service client</a> : null}
      {warning ? <p className="form-error" role="alert">{warning}</p> : null}
      <div className="modal-actions">
        <Button variant="ghost" disabled={blocked} onClick={close}>{settled ? "Fermer" : "Annuler"}</Button>
        {uncertain && verification?.kind === "not-debited" ? <Button onClick={() => void retry()}>Je n’ai pas été débité, réessayer</Button>
          : uncertain ? <Button variant="secondary" pending={verification?.kind === "checking"} onClick={() => void verify()}>Vérifier mes points</Button>
          : !settled ? <Button pending={pending} disabled={!canObtain} onClick={() => { if (!justSettled()) void confirm(); }}>Confirmer</Button> : null}
      </div>
    </Modal> : null}
  </>;
}
