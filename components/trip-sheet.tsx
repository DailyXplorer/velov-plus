"use client";

import { type KeyboardEvent, useContext, useEffect, useState } from "react";
import { BicycleIcon, CaretDownIcon, CaretRightIcon, CheckIcon, CopyIcon, EnvelopeSimpleIcon, LightningIcon, SendIcon, StarIcon, XIcon } from "./icons";
import { writeAboutTrip } from "./contact-support";
import { type Outcome, type Trip, canRate, formatCountSans, formatDate, formatDuration, formatPrice } from "@/lib/models";
import { type Stars, dismissTrip, sendStars, starLabels } from "@/lib/trip-end";
import { browserStorage } from "@/lib/guest";
import { UNCERTAIN, UNVERIFIED, isUncertain } from "@/lib/outcome";
import { ratingCheck } from "@/lib/checks";
import { blockedMessage, runOnce, settleHeld } from "@/lib/operations";
import { sessionGate } from "@/lib/session-gate";
import { readDashboard } from "./get-json";
import { operations, useAccountKey, useOperation, useSending, useSettledPause } from "./operations";
import { BookingsContext } from "./bike-actions";
import { formatDistance } from "@/lib/geo";
import { Button, Eyebrow, Modal, TextButton } from "./ui";
import { BikeDrawer } from "./station-bikes";
import { forgetStats } from "./stats";

const statuses: Record<string, string> = { REQUESTED: "Demandé", STARTED: "En cours", PAUSED: "En pause", FINISHED: "Terminé", AUTO_FINISHED: "Terminé automatiquement", REJECTED: "Refusé", TIMEOUT: "Expiré", ERROR: "En erreur", WARNING: "Avertissement", REVERSED: "Annulé" };
const ratedHere = new Set<string>();

function tripTimes(trip: Trip) {
  if (!trip.startedAt) return "Date indisponible";
  const time = (value: string) => formatDate(value, { hour: "2-digit", minute: "2-digit" });
  return <>{formatDate(trip.startedAt, { day: "numeric", month: "long", year: "numeric" })}, <span className="clock">{trip.endedAt ? `de ${time(trip.startedAt)} à ${time(trip.endedAt)}` : `à ${time(trip.startedAt)}`}</span></>;
}

function pointsLine({ pointsEarned: earned, pointsSpent: spent }: Trip) {
  const points = (count: number) => `${formatCountSans(count)} point${count > 1 ? "s" : ""}`;
  if (earned > 0 && spent > 0) return `Vous avez gagné ${points(earned)} et dépensé ${points(spent)}.`;
  if (earned > 0) return `Vous avez gagné ${points(earned)}.`;
  if (spent > 0) return `Vous avez dépensé ${points(spent)}.`;
  return null;
}

function Stop({ label, station, stand }: { label: string; station: string | null; stand: number | null }) {
  return <div><small>{label}</small><span>{station ?? "Non renseignée"}{stand != null ? <span className="trip-stand">Borne {stand}</span> : null}</span></div>;
}

const starNumbers: Stars[] = [1, 2, 3, 4, 5];

function useDigest() {
  const email = useContext(BookingsContext)?.email ?? null;
  const accountKey = useAccountKey(email ?? "");
  return email ? accountKey : null;
}

function useRateKey(tripId: string) {
  const digest = useDigest();
  return digest ? `rate:${digest}:${tripId}` : null;
}

function RateBike({ trip, bikeNumber, onLater, onRated }: { trip: Trip; bikeNumber: number; onLater: () => void; onRated: () => void }) {
  const digest = useDigest();
  const rateKey = useRateKey(trip.id);
  const operation = useOperation(rateKey);
  const sendingHere = useSending();
  const [chosen, setStars] = useState<Stars | null>(null);
  const [refused, setRefused] = useState<Outcome | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [unverified, setUnverified] = useState(false);
  const held = starNumbers.find((value) => value === operation?.meta.stars);
  const stars = operation ? held ?? null : chosen;
  const failure = operation ? operation.outcome : refused;
  const sending = operation?.status === "sending";
  const uncertain = operation?.status === "uncertain";
  const justSettled = useSettledPause(operation && uncertain ? operation.id : null);

  function chooseByArrow(event: KeyboardEvent<HTMLButtonElement>, from: Stars) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (starNumbers.indexOf(from) + step + starNumbers.length) % starNumbers.length;
    event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
    choose(starNumbers[next]);
  }

  function choose(value: Stars) {
    setStars(value);
    setRefused(null);
    setNotice(null);
  }

  async function submit(picked: Stars) {
    if (justSettled()) return;
    setRefused(null);
    setNotice(null);
    if (!rateKey || !digest) return;
    const stamp = sessionGate.stamp();
    const outcome = await runOnce(operations, rateKey, () => sendStars(trip.id, bikeNumber, picked, digest), { keep: true, meta: { stars: picked } });
    if (!stamp.live()) return;
    if (typeof outcome === "string") { const message = blockedMessage(outcome, operations.get(rateKey) !== null); if (message) setNotice(message); return; }
    if (outcome.ok) return rated();
    if (!isUncertain(outcome)) return setRefused(outcome);
    await verify(false);
  }

  function rated() {
    ratedHere.add(trip.id);
    forgetStats();
    onRated();
  }

  async function verify(asked = true) {
    if (!rateKey) return;
    const stamp = sessionGate.stamp();
    setUnverified(false);
    setChecking(true);
    const settled = await settleHeld(operations, rateKey, async () => ratingCheck(await readDashboard(digest), trip.id));
    setChecking(false);
    if (!stamp.live()) return;
    if (settled?.kind === "done") rated();
    else if (settled?.kind === "refused") setRefused(settled.outcome);
    else if (settled) setUnverified(asked);
  }

  return (
    <section className="trip-rate" aria-labelledby="trip-rate-title">
      <h3 id="trip-rate-title" className="trip-rate-title">Évaluation du vélo</h3>
      <div className="trip-rate-stars" role="radiogroup" aria-labelledby="trip-rate-title">
        {starNumbers.map((value) => (
          <button key={value} type="button" role="radio" aria-checked={stars === value} aria-label={`${value} étoile${value > 1 ? "s" : ""} sur 5 · ${starLabels[value]}`}
            className={`trip-rate-star${stars != null && value <= stars ? " is-on" : ""}`} disabled={operation !== null} tabIndex={value === (stars ?? 1) ? 0 : -1} onKeyDown={(event) => chooseByArrow(event, value)} onClick={() => choose(value)}>
            <StarIcon size={34} weight={stars != null && value <= stars ? "fill" : "light"} aria-hidden="true"/>
          </button>
        ))}
      </div>
      <p className={`trip-rate-label${stars == null ? " is-empty" : ""}`} aria-live="polite">{stars != null ? starLabels[stars] : "Touchez une étoile"}</p>
      {failure ? (
        <div className="trip-rate-failure" role="alert"><p className="form-error">{failure.message}</p>{uncertain ? <p className="uncertain-note">{unverified ? UNVERIFIED : UNCERTAIN}</p> : null}</div>
      ) : null}
      {notice ? <p className="form-error" role="alert">{notice}</p> : null}
      <div className="trip-rate-actions">
        {operation ? <>{!sendingHere ? <TextButton onClick={onLater}>Fermer</TextButton> : null}<Button variant="secondary" pending={sending || checking} onClick={() => void verify()}>Vérifier</Button></> : <>
          {!sendingHere ? <TextButton onClick={onLater}>Plus tard</TextButton> : null}
          <Button disabled={stars == null || !rateKey} onClick={() => { if (stars != null) void submit(stars); }}><SendIcon size={17} weight="light" aria-hidden="true"/>Envoyer</Button>
        </>}
      </div>
    </section>
  );
}

function CopyCode({ token }: { token: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <dd className="trip-token">{token}
      <button className="icon-button" aria-label={copied ? "Code copié" : "Copier le code du trajet"} title={copied ? "Copié" : "Copier"}
        onClick={() => void navigator.clipboard?.writeText(token).then(() => setCopied(true), () => setCopied(false))}>
        {copied ? <CheckIcon size={16} weight="bold"/> : <CopyIcon size={16} weight="light"/>}
      </button>
    </dd>
  );
}

export function TripSheet({ trip, onClose }: { trip: Trip; onClose: () => void }) {
  const [bikeOpen, setBikeOpen] = useState(false);
  const [ratedNow, setRatedNow] = useState<string | null>(null);
  const sending = useSending();
  const points = pointsLine(trip);
  const rated = trip.isRated === true || ratedHere.has(trip.id) || ratedNow === trip.id;
  const sameStation = trip.startStationNumber != null && trip.startStationNumber === trip.endStationNumber;
  const rateKey = useRateKey(trip.id);
  useEffect(() => { const held = rateKey ? operations.get(rateKey) : null; if (rateKey && trip.isRated === true && held) void operations.clear(rateKey, held.id); }, [rateKey, trip.isRated]);
  return (
    <>
      <Modal titleId="trip-detail-title" onClose={sending ? () => {} : onClose}>
        <div className="modal-heading">
          <h2 id="trip-detail-title">Trajet</h2>
          <button className="icon-button" aria-label="Fermer" disabled={sending} onClick={onClose}><XIcon size={20} weight="light"/></button>
        </div>
        <p className="detail-date">{tripTimes(trip)}</p>
        <div className="detail-type">
          <Eyebrow icon={trip.bikeType === "electrical" ? LightningIcon : BicycleIcon}>{trip.bikeType === "electrical" ? "Électrique" : trip.bikeType === "mechanical" ? "Mécanique" : "Vélo’v"}</Eyebrow>
          {trip.bikeNumber != null ? <button className="text-button" onClick={() => setBikeOpen(true)}>Vélo {trip.bikeNumber}<CaretRightIcon size={14} weight="bold" aria-hidden="true"/></button> : null}
        </div>
        <div className="trip-detail-route">
          <Stop label="Départ" station={trip.startStation} stand={trip.startStand}/>
          <Stop label="Arrivée" station={trip.endStation} stand={trip.endStand}/>
        </div>
        <div className="trip-detail-facts">
          <span><small>Durée</small><strong>{trip.duration != null ? formatDuration(trip.duration) : "—"}</strong></span>
          <span><small>Distance</small><strong>{trip.distance != null && !sameStation ? `≈ ${formatDistance(trip.distance)}` : "—"}</strong></span>
          <span><small>Payé</small><strong>{trip.price != null ? formatPrice(trip.price) : "—"}</strong>{trip.discount > 0 && trip.fullPrice != null ? <span className="trip-fact-note">{`Prix\u00a0${formatPrice(trip.fullPrice)}`} · {`Remise\u00a0${formatPrice(trip.discount)}`}</span> : null}</span>
        </div>
        {points ? <p className="trip-points">{points}</p> : null}
        {trip.litigious ? (
          <div className="trip-alert" role="note">
            <p>Vélo’v a signalé ce trajet comme litigieux.</p>
            <Button variant="secondary" onClick={() => writeAboutTrip(trip.id)}><EnvelopeSimpleIcon size={18} weight="light" aria-hidden="true"/>Écrire au service client</Button>
          </div>
        ) : null}
        {!rated && trip.bikeNumber != null && canRate(trip) ? <RateBike trip={trip} bikeNumber={trip.bikeNumber} onLater={() => { dismissTrip(browserStorage(), trip.id); onClose(); }} onRated={() => setRatedNow(trip.id)}/> : null}
        {rated || trip.token || trip.status !== "FINISHED" ? (
          <details className="bike-more">
            <summary>Détails<CaretDownIcon size={14} weight="bold" aria-hidden="true"/></summary>
            <dl className="account-details bike-details">
              {rated ? <div><dt>Note du vélo</dt><dd>Vous avez déjà noté ce vélo</dd></div> : null}
              {trip.token ? <div><dt>Code du trajet</dt><CopyCode token={trip.token}/></div> : null}
              {trip.status !== "FINISHED" ? <div><dt>Statut</dt><dd>{statuses[trip.status] ?? trip.status}</dd></div> : null}
            </dl>
          </details>
        ) : null}
      </Modal>
      {bikeOpen && trip.bikeNumber != null ? <BikeDrawer number={trip.bikeNumber} backLabel="Retour au trajet" onClose={() => setBikeOpen(false)}/> : null}
    </>
  );
}

export function TripEndedSheet({ trip, onClose }: { trip: Trip; onClose: () => void }) {
  const sending = useSending();
  const close = () => { dismissTrip(browserStorage(), trip.id); onClose(); };
  const [rateable] = useState(() => trip.isRated !== true && !ratedHere.has(trip.id) && canRate(trip));
  return (
    <Modal titleId="trip-ended-title" onClose={sending ? () => {} : close}>
      <div className="modal-heading">
        <h2 id="trip-ended-title">Trajet terminé</h2>
        <button className="icon-button" aria-label="Fermer" disabled={sending} onClick={close}><XIcon size={20} weight="light"/></button>
      </div>
      <p className="detail-date">{tripTimes(trip)}</p>
      <div className="trip-detail-route">
        <Stop label="Arrivée" station={trip.endStation} stand={trip.endStand}/>
      </div>
      <div className="trip-detail-facts trip-ended-facts">
        <span><small>Durée</small><strong>{trip.duration != null ? formatDuration(trip.duration) : "—"}</strong></span>
        <span><small>Payé</small><strong>{trip.price != null ? formatPrice(trip.price) : "—"}</strong></span>
      </div>
      {rateable && trip.bikeNumber != null ? <RateBike trip={trip} bikeNumber={trip.bikeNumber} onLater={close} onRated={close}/>
        : <div className="modal-actions"><Button variant="secondary" onClick={close}>Fermer</Button></div>}
    </Modal>
  );
}
