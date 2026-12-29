"use client";

import { useId, useState } from "react";
import { NavigationArrowIcon, TimerIcon, XIcon } from "./icons";
import { type Outcome, type Station, outcomeSchema } from "@/lib/models";
import { fullStations } from "@/lib/via-models";
import { UNCERTAIN, isUncertain, networkFailure, routeFailure } from "@/lib/outcome";
import { findPosition, formatDistance, haversine, reportLocationFailure, type Point } from "@/lib/geo";
import { toaster } from "@/lib/toast";
import { ACCOUNT_HEADER, blockedMessage, runOnce, onceHeader } from "@/lib/operations";
import { sessionGate } from "@/lib/session-gate";
import { operations, useAccountKey, useOperation, useSending } from "./operations";
import { Button, Modal, SelectField } from "./ui";
import { OnRedPill } from "./bike-actions";

export function ViaAction({ stations, account, tripId }: { stations: Station[]; account: string; tripId: string }) {
  const titleId = useId();
  const digest = useAccountKey(account);
  const operationKey = digest ? `via:${digest}:${tripId}` : null;
  const operation = useOperation(operationKey);
  const sendingHere = useSending();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [position, setPosition] = useState<Point | null>(null);
  const [locating, setLocating] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [refusal, setFailure] = useState<Outcome | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const choices = fullStations(stations, query, position);
  const held = operation ? { number: Number(operation.meta.number), name: String(operation.meta.name) } : null;
  const station = held ?? choices.find((item) => String(item.number) === selected);
  const failure = operation?.outcome ?? refusal;
  const pending = operation?.status === "sending";

  function close() { if (!operations.sending()) { setOpen(false); setReviewing(false); setFailure(null); setNotice(null); } }
  function locate() {
    if (!navigator.geolocation) { toaster.show("La localisation n’est pas disponible. Recherchez une station par son nom."); return; }
    setLocating(true);
    findPosition(navigator.geolocation).then(({ coords }) => { setPosition({ lat: coords.latitude, lon: coords.longitude }); setLocating(false); },
      async (error: unknown) => { await reportLocationFailure(error); setLocating(false); });
  }
  async function confirm() {
    if (!station || !operationKey || !digest) return;
    setFailure(null);
    setNotice(null);
    const stamp = sessionGate.stamp();
    const outcome = await runOnce(operations, operationKey, async () => {
      const startedAt = Date.now();
      try {
        const response = await fetch("/api/account/via", { method: "POST", headers: { "Content-Type": "application/json", [ACCOUNT_HEADER]: digest, ...onceHeader() }, body: JSON.stringify({ stationNumber: station.number, tripId }), signal: AbortSignal.timeout(40_000) });
        const body: unknown = await response.json().catch(() => null);
        const parsed = outcomeSchema.safeParse(body);
        return parsed.success ? parsed.data : routeFailure(response.status, body, "La réponse de Vélo’v n’a pas pu être lue. Les 15 minutes ont peut-\u2060être été ajoutées.");
      } catch (error) {
        return networkFailure("Vélo’v ne répond pas. Les 15 minutes ont peut-\u2060être été ajoutées.", error, startedAt);
      }
    }, { keep: true, meta: { number: station.number, name: station.name } });
    if (!stamp.live()) return;
    if (typeof outcome === "string") { const message = blockedMessage(outcome, operations.get(operationKey) !== null); if (message) setNotice(message); return; }
    if (!outcome.ok) { if (!isUncertain(outcome)) setFailure(outcome); return; }
    toaster.confirm("15 minutes ont été ajoutées à votre trajet.");
    setOpen(false); setReviewing(false); setSelected(""); setQuery("");
  }
  return <span className="ongoing-extra">
    <OnRedPill icon={TimerIcon} onClick={() => setOpen(true)}>15 minutes de plus</OnRedPill>
    {open ? <Modal titleId={titleId} onClose={close}>
      <div onKeyDownCapture={(event) => { if (pending && sendingHere && event.key === "Escape") event.preventDefault(); }}>
        <div className="modal-heading"><h2 id={titleId}>15 minutes de plus</h2><button className="icon-button" aria-label="Fermer" disabled={pending && sendingHere} onClick={close}><XIcon size={20} weight="light"/></button></div>
        {(reviewing || held) && station ? <>
          <p className="write-question">La station <strong>{station.name} (N° {station.number})</strong> est pleine. Voulez-vous demander 15 minutes de plus pour rejoindre une autre station ?</p>
          {failure ? <><p className="form-error" role="alert">{failure.message}</p>{isUncertain(failure) ? <p className="uncertain-note">{UNCERTAIN}</p> : null}</> : null}
          {notice ? <p className="form-error" role="alert">{notice}</p> : null}
          <div className="modal-actions">{failure && isUncertain(failure) ? <Button variant="ghost" onClick={close}>Fermer</Button> : <><Button variant="ghost" disabled={pending} onClick={() => { setFailure(null); setNotice(null); setReviewing(false); }}>Retour</Button><Button pending={pending} disabled={!operationKey} onClick={() => void confirm()}>Confirmer</Button></>}</div>
        </> : <div className="via-form">
          <p>Choisissez la station pleine où vous vouliez rendre votre vélo.</p>
          <label className="field"><span className="metric-label">Rechercher une station pleine</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Nom, adresse ou numéro"/></label>
          <Button variant="secondary" pending={locating} onClick={locate}><NavigationArrowIcon size={17} weight="light" aria-hidden="true"/>Autour de moi</Button>
          {choices.length ? <SelectField label="Station pleine" hideLabel placeholder="Choisir une station" value={selected} onChange={setSelected} options={[...choices.map((item) => ({ value: String(item.number), label: `${item.name} · N° ${item.number}${position ? ` · ${formatDistance(haversine(position, item))}` : ""}` }))]}/> : <p>Aucune station pleine ne correspond à votre recherche.</p>}
          <div className="modal-actions"><Button variant="ghost" onClick={close}>Annuler</Button><Button disabled={!station} onClick={() => setReviewing(true)}>Continuer</Button></div>
        </div>}
      </div>
    </Modal> : null}
  </span>;
}
