"use client";

import { type ReactNode, useId, useRef, useState } from "react";
import { z } from "zod";
import { DownloadSimpleIcon, PencilIcon, XIcon } from "./icons";
import { ADDRESS_MAX, NAME_MAX, type Dashboard, type Outcome, type ProfileBody, type Receipt, type Station, type Trip, autoSpendResultSchema, formatDate, formatPhone, outcomeSchema } from "@/lib/models";
import { type Draft, changesOf, countries, countryName, draftOf, dropSent, rebaseDraft } from "@/lib/profile-draft";
import { type Check, UNCERTAIN, UNVERIFIED, isUncertain, networkFailure, technicalLine } from "@/lib/outcome";
import { journal } from "@/lib/journal";
import { favoriteSaved, favoriteUnsure, toaster } from "@/lib/toast";
import { ACCOUNT_HEADER, type Operation, accountDigest, blockedMessage, runOnce, settleHeld, onceHeader } from "@/lib/operations";
import { sessionGate } from "@/lib/session-gate";
import { autoSpendCheck, favoriteCheck, profileMeta, sameProfileChange, storedProfileCheck } from "@/lib/checks";
import { readDashboard } from "./get-json";
import { operations, useAccountKey, useHeldBack, useOperation, useSending, useSettledPause } from "./operations";
import { topModal } from "./toast";
import { Button, FavoriteToggle, Modal, SelectField } from "./ui";

const errorSchema = z.object({ error: z.string(), code: z.string().optional() });
const failure = (httpStatus: number, code: string | null, message: string): Outcome => ({ ok: false, httpStatus, transactionState: null, code, message, detail: null });
export const SOON = "Bientôt disponible";

async function sendWrite(url: string, method: "POST" | "PATCH" | "DELETE", account: string | null, body?: unknown): Promise<{ outcome: Outcome; data: unknown }> {
  let response: Response;
  const startedAt = Date.now();
  try {
    response = await fetch(url, { method, headers: { ...onceHeader(), ...(account ? { [ACCOUNT_HEADER]: account } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(40_000) });
  } catch (error) {
    return { outcome: networkFailure("Le serveur ne répond pas. La modification a peut-\u2060être été prise en compte.", error, startedAt), data: null };
  }
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = errorSchema.safeParse(data);
    return { outcome: failure(response.status, error.success ? error.data.code ?? null : null, error.success ? error.data.error : "Le service ne répond pas."), data };
  }
  const outcome = outcomeSchema.safeParse(data);
  return { outcome: outcome.success ? outcome.data : failure(response.status, "local.unreadable", "La réponse de Vélo’v n’a pas pu être lue. La modification a peut-\u2060être été prise en compte."), data };
}

type Step = { kind: "confirm" } | { kind: "failed"; outcome: Outcome } | { kind: "notice"; message: string };

function ConfirmDialog({ title, children, operationKey, meta, run, check, onDone, onClose }: { title: string; children?: ReactNode; operationKey: string | null; meta: Operation["meta"]; run: () => Promise<Outcome>; check: (held: Operation) => Promise<Check>; onDone: (meta: Operation["meta"]) => void; onClose: () => void }) {
  const titleId = useId();
  const operation = useOperation(operationKey);
  const sendingHere = useSending(operationKey);
  const [step, setStep] = useState<Step>({ kind: "confirm" });
  const [checking, setChecking] = useState(false);
  const [unverified, setUnverified] = useState(false);
  const sending = operation?.status === "sending";
  const uncertain = operation?.status === "uncertain" ? operation.outcome ?? failure(0, "network", UNVERIFIED) : null;
  const shown = uncertain ?? (step.kind === "failed" ? step.outcome : null);
  const busy = sending && sendingHere || checking;
  const justSettled = useSettledPause(uncertain && operation ? operation.id : null);
  const heldByPage = useSending();
  useHeldBack(busy && !heldByPage);

  async function verify(asked = true) {
    const held = operationKey ? operations.get(operationKey) : null;
    if (!operationKey || checking) return;
    const stamp = sessionGate.stamp();
    setUnverified(false);
    setChecking(true);
    const settled = await settleHeld(operations, operationKey, check);
    setChecking(false);
    if (settled?.kind === "done" && stamp.live()) { onDone(held?.meta ?? meta); onClose(); }
    else if (settled?.kind === "refused") setStep({ kind: "failed", outcome: settled.outcome });
    else if (settled) setUnverified(asked);
  }

  async function confirm() {
    if (!operationKey || justSettled()) return;
    setStep({ kind: "confirm" });
    const stamp = sessionGate.stamp();
    const outcome = await runOnce(operations, operationKey, run, { keep: true, meta });
    if (typeof outcome === "string") { const message = blockedMessage(outcome, operations.get(operationKey) !== null); if (message) setStep({ kind: "notice", message }); return; }
    if (outcome.ok) { if (stamp.live()) { onDone(meta); onClose(); } }
    else if (isUncertain(outcome)) await verify(false);
    else setStep({ kind: "failed", outcome });
  }

  return (
    <Modal titleId={titleId} onClose={busy ? () => {} : onClose}>
      <div className="modal-heading">
        <h2 id={titleId}>{title}</h2>
        <button className="icon-button" aria-label="Fermer" disabled={busy} onClick={onClose}><XIcon size={20} weight="light"/></button>
      </div>
      {children ? <div className="write-question">{children}</div> : null}
      {shown ? <p className="form-error" role="alert">{shown.message ?? (uncertain ? UNVERIFIED : "La modification n’a pas abouti.")}</p> : null}
      {uncertain ? unverified ? <p className="uncertain-note" role="alert">{UNVERIFIED}</p> : <p className="uncertain-note">{UNCERTAIN}</p> : null}
      {step.kind === "notice" ? <p className="form-error" role="alert">{step.message}</p> : null}
      <div className="modal-actions">
        {uncertain ? <><Button variant="ghost" disabled={busy} onClick={onClose}>Fermer</Button><Button variant="secondary" pending={checking} onClick={() => void verify()}>Vérifier</Button></> : <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>Annuler</Button>
          <Button pending={sending} disabled={!operationKey} onClick={() => void confirm()}>Confirmer</Button>
        </>}
      </div>
    </Modal>
  );
}

function Switch({ checked, label, disabled = false, onClick }: { checked: boolean; label: string; disabled?: boolean; onClick?: () => void }) {
  return <button type="button" role="switch" className="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={onClick}/>;
}

export function AutoSpendSetting({ value, account, onChanged }: { value: boolean | null; account: string; onChanged: (value: boolean) => void }) {
  const [asking, setAsking] = useState(false);
  const confirmed = useRef<boolean | null>(null);
  const digest = useAccountKey(account);
  const operationKey = digest ? `autoSpend:${digest}` : null;
  const operation = useOperation(operationKey);
  const next = operation ? operation.meta.wanted === 1 : !value;
  return (
    <div className="setting-row">
      <div>
        <span className="metric-label">Utilisation automatique</span>
        <strong className="setting-value">{value == null ? "Indisponible pour le moment" : value ? "Activée" : "Désactivée"}</strong>
        <small className="setting-help">Vos points paient les minutes au-delà du temps gratuit.</small>
      </div>
      {value != null ? <Switch checked={value} label="Utilisation automatique des points" onClick={() => setAsking(true)}/> : null}
      {asking ? (
        <ConfirmDialog title={next ? "Activer l’utilisation automatique ?" : "Désactiver l’utilisation automatique ?"} onClose={() => setAsking(false)}
          operationKey={operationKey} meta={{ wanted: next ? 1 : 0 }}
          onDone={() => onChanged(confirmed.current ?? next)} check={async (held) => autoSpendCheck(await readDashboard(digest), held.meta.wanted === 1)}
          run={async () => {
            const { outcome, data } = await sendWrite("/api/account/rewards", "PATCH", digest, { autoSpend: next });
            const result = autoSpendResultSchema.safeParse(data);
            confirmed.current = outcome.ok && result.success ? result.data.autoSpend : null;
            return outcome;
          }}>
          <p>{next ? "Vos points régleront automatiquement les minutes au-delà de la période gratuite." : "Vos points ne régleront plus les minutes au-delà de la période gratuite."}</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

export function FavoriteButton({ station, favorite, account, onPress, onChanged }: { station: Station; favorite: boolean; account: string; onPress: () => void; onChanged: (number: number, favorite: boolean) => void }) {
  const [asking, setAsking] = useState(false);
  const star = useRef<HTMLButtonElement>(null);
  const digest = useAccountKey(account);
  const operationKey = digest ? `favorite:${digest}:${station.number}` : null;
  const operation = useOperation(operationKey);
  const next = operation ? operation.meta.wanted === 1 : !favorite;
  const sending = operation?.status === "sending";
  const run = async () => (await sendWrite(`/api/account/favorites/${station.number}`, next ? "POST" : "DELETE", digest)).outcome;

  function saved() {
    onChanged(station.number, next);
    toaster.confirm(favoriteSaved(station.name, next));
  }

  async function toggle() {
    if (!operationKey || sending) return;
    if (operation) { setAsking(true); return; }
    const stamp = sessionGate.stamp();
    const outcome = await runOnce(operations, operationKey, run, { keep: true, meta: { wanted: next ? 1 : 0 } });
    if (!stamp.live()) return;
    if (typeof outcome === "string") { const message = blockedMessage(outcome, operations.get(operationKey) !== null); if (message) toaster.show(message); }
    else if (outcome.ok) saved();
    else if (isUncertain(outcome)) { if (star.current?.offsetParent && !topModal()) setAsking(true); else toaster.show(favoriteUnsure(station.name, next)); }
    else toaster.show(outcome.message ?? "Votre favori n’a pas pu être enregistré. Réessayez.");
  }

  return (
    <>
      <FavoriteToggle ref={star} favorite={sending ? next : favorite} pending={sending} onClick={() => { onPress(); void toggle(); }}/>
      {asking ? (
        <ConfirmDialog title={next ? "Ajouter cette station à vos favoris ?" : "Retirer cette station de vos favoris ?"} onClose={() => setAsking(false)}
          operationKey={operationKey} meta={{ wanted: next ? 1 : 0 }}
          onDone={saved} check={async (held) => favoriteCheck(await readDashboard(digest), station.number, held.meta.wanted === 1)}
          run={run}/>
      ) : null}
    </>
  );
}

function periodLabel({ start, end }: Receipt) {
  const date = (value: string) => formatDate(value, { day: "numeric", month: "short", year: "numeric" }).replace(/ /g, "\u00a0");
  if (start && end) return `Du ${date(start)} au ${date(end)}`;
  return start ? `Depuis le ${date(start)}` : end ? `Jusqu’au ${date(end)}` : "Les dates ne sont pas connues";
}

function ReceiptRow({ receipt, account }: { receipt: Receipt; account: string }) {
  const [pending, setPending] = useState(false);

  function failed(outcome: Outcome) {
    journal(`receipt · ${technicalLine(outcome)}`);
    toaster.show(outcome.message ?? "Le reçu n’a pas pu être téléchargé.");
  }

  async function download() {
    if (pending) return;
    setPending(true);
    try {
      let response: Response;
      const startedAt = Date.now();
      try {
        response = await fetch("/api/account/receipts", { method: "POST", headers: { "Content-Type": "application/json", [ACCOUNT_HEADER]: await accountDigest(account) }, body: JSON.stringify({ subscriptionId: receipt.subscriptionId, periodId: receipt.periodId }), signal: AbortSignal.timeout(40_000) });
      } catch (error) {
        failed(networkFailure("Le serveur ne répond pas. Réessayez dans un instant.", error, startedAt));
        return;
      }
      if (response.ok && response.headers.get("content-type")?.startsWith("application/pdf")) {
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement("a");
        link.href = url;
        link.download = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "recu-velov.pdf";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        return;
      }
      const data: unknown = await response.json().catch(() => null);
      const outcome = outcomeSchema.safeParse(data);
      const error = errorSchema.safeParse(data);
      failed(outcome.success ? outcome.data : failure(response.status, error.success ? error.data.code ?? null : null, error.success ? error.data.error : "Le reçu n’a pas pu être téléchargé."));
    } finally {
      setPending(false);
    }
  }

  return (
    <li className="receipt-row">
      <span><strong>{receipt.title}</strong><small>{periodLabel(receipt)}</small></span>
      <Button variant="secondary" pending={pending} onClick={() => void download()} aria-label={`Télécharger le reçu, ${periodLabel(receipt)}`}><DownloadSimpleIcon size={17} weight="light" aria-hidden="true"/>Reçu</Button>
    </li>
  );
}

export function Receipts({ receipts, account }: { receipts: Receipt[] | null; account: string }) {
  if (!receipts?.length) return null;
  return (
    <div className="receipts">
      <h3 className="metric-label">Reçus</h3>
      <ul>{receipts.map((receipt) => <ReceiptRow key={receipt.periodId} receipt={receipt} account={account}/>)}</ul>
    </div>
  );
}

export { AutoRenewal } from "./auto-renewal";

type Profile = Dashboard["profile"];

function Field({ label, value, onChange, maxLength, inputMode, autoComplete }: { label: string; value: string; onChange: (value: string) => void; maxLength?: number; inputMode?: "tel" | "numeric" | "text"; autoComplete?: string }) {
  return <label className="field"><span className="metric-label">{label}</span><input value={value} maxLength={maxLength} inputMode={inputMode} autoComplete={autoComplete} onChange={(event) => onChange(event.target.value)}/></label>;
}

const EARLIER_SAVED = "Votre modification précédente est enregistrée. Appuyez de nouveau sur Enregistrer pour envoyer celle-ci.";

export function ProfileCoordinates({ profile, account, onSaved }: { profile: Profile; account: string; onSaved: () => void }) {
  const [form, setForm] = useState<{ draft: Draft; from: Profile } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ body: ProfileBody | null; meta: Operation["meta"] } | null>(null);
  const [differs, setDiffers] = useState(false);
  const digest = useAccountKey(account);
  const operationKey = digest ? `profile:${digest}` : null;
  const held = useOperation(operationKey);
  const draft = form && rebaseDraft(form.draft, form.from, profile);
  const set = (key: keyof Draft) => (value: string) => setForm((current) => current && { draft: { ...rebaseDraft(current.draft, current.from, profile), [key]: value }, from: profile });

  async function review() {
    if (!draft) return;
    setNotice(null);
    const result = changesOf(profile, draft);
    if (!result) { setError("Vous n’avez rien modifié."); return; }
    if ("error" in result) { setError(result.error); return; }
    setError(null);
    setAsking({ body: result.body, meta: await profileMeta(profile, result.body) });
  }

  function done(saved: Operation["meta"]) {
    if (!asking?.body || sameProfileChange(saved, asking.meta)) setForm(null);
    else setNotice(EARLIER_SAVED);
    onSaved();
  }

  async function check(held: Operation) {
    const state = await storedProfileCheck((await readDashboard(digest)).profile, held.meta);
    setDiffers(state === "different" && asking !== null && sameProfileChange(held.meta, asking.meta));
    if (state === "different") onSaved();
    return state;
  }

  function closed() {
    const sent = asking?.body;
    if (differs && sent && !held) setForm((current) => current && { draft: dropSent(rebaseDraft(current.draft, current.from, profile), sent, profile), from: profile });
    setDiffers(false);
    setAsking(null);
  }

  return (
    <>
      {draft ? (
        <form className="profile-form" onSubmit={(event) => { event.preventDefault(); void review(); }} noValidate>
          <div className="field-pair name-pair">
            <Field label="Prénom" value={draft.firstName} onChange={set("firstName")} maxLength={NAME_MAX} autoComplete="given-name"/>
            <Field label="Nom" value={draft.lastName} onChange={set("lastName")} maxLength={NAME_MAX} autoComplete="family-name"/>
          </div>
          <Field label="Adresse" value={draft.address} onChange={set("address")} maxLength={ADDRESS_MAX} autoComplete="address-line1"/>
          <Field label="Complément" value={draft.complement} onChange={set("complement")} maxLength={ADDRESS_MAX} autoComplete="address-line2"/>
          <div className="field-pair">
            <Field label="Code postal" value={draft.zipCode} onChange={set("zipCode")} maxLength={10} inputMode="numeric" autoComplete="postal-code"/>
            <Field label="Ville" value={draft.city} onChange={set("city")} maxLength={60} autoComplete="address-level2"/>
          </div>
          <SelectField label="Pays" value={draft.country} onChange={set("country")} options={countries.some((country) => country.value === draft.country) ? countries : [...countries, { value: draft.country, label: draft.country }]}/>
          <Field label="Téléphone" value={draft.phone} onChange={set("phone")} maxLength={20} inputMode="tel" autoComplete="tel"/>
          {error ? <p className="form-error" role="alert">{error}</p> : notice ? <p className="soon-note" role="status">{notice}</p> : null}
          <div className="profile-form-actions">
            <Button variant="ghost" onClick={() => setForm(null)}>Annuler</Button>
            <button type="submit" className="button button-primary"><span className="button-content">Enregistrer</span></button>
          </div>
        </form>
      ) : (
        <>
          <dl className="account-details">
            <div><dt>Adresse</dt><dd>{[profile.address, profile.addressComplement].filter(Boolean).join(", ") || "Non renseignée"}<small>{[profile.zipCode, profile.city].filter(Boolean).join(" ")}{profile.country ? `${profile.zipCode || profile.city ? " · " : ""}${countryName(profile.country)}` : ""}</small></dd></div>
            <div><dt>Téléphone</dt><dd>{profile.phoneNumber ? formatPhone(profile.phoneNumber) : "Non renseigné"}</dd></div>
          </dl>
          <Button variant="secondary" onClick={() => { if (held) { setAsking({ body: null, meta: held.meta }); return; } setError(null); setNotice(null); setForm({ draft: draftOf(profile), from: profile }); }}><PencilIcon size={17} weight="light" aria-hidden="true"/>Modifier mes coordonnées</Button>
        </>
      )}
      {asking ? (
        <ConfirmDialog title="Enregistrer les modifications ?" onClose={closed}
          onDone={done} check={check} operationKey={operationKey} meta={asking.meta}
          run={async () => asking.body ? (await sendWrite("/api/account/profile", "PATCH", digest, asking.body)).outcome : failure(0, "local.profile.redo", "Modifiez de nouveau vos coordonnées.")}/>
      ) : null}
    </>
  );
}

export { ContactSupport } from "./contact-support";

export { InviteFriend } from "./invite-friend";
