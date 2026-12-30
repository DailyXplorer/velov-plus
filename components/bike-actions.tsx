"use client";

import { type ReactNode, createContext, useContext, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { BicycleIcon, ClockIcon, type Icon, LetterCirclePIcon, LockOpenIcon, TimerIcon, WarningIcon, XIcon } from "./icons";
import { BOOKING_MINUTES, BOOKING_POINTS, RELEASE_DISTANCE, RELEASE_SECONDS, type Booking, type Outcome, type Trip, bookingSchema, formatCountSans, formatDate } from "@/lib/models";
import { haversine } from "@/lib/geo";
import { MAX_BIKES, SESSION_RENEWED, UNVERIFIED, isUncertain, refusesBike } from "@/lib/outcome";
import { type Ride, pollUnlock, readBookingCheck, releaseUntil, rideAfter, rideMessage, sendBikeAction, unlockCheck, warnsOfDistance } from "@/lib/bike-action";
import { tripCheckSchema } from "@/lib/trip-end";
import { ACCOUNT_HEADER, blockedMessage, runOnce, settleHeld } from "@/lib/operations";
import { sessionGate } from "@/lib/session-gate";
import { toaster } from "@/lib/toast";
import { accountJson } from "./get-json";
import { canConfirm, passNote } from "@/lib/second-ride";
import { operations, useAccountKey, useOperation, useSending, useSettledPause } from "./operations";
import { useSecondRide } from "./second-ride";
import { Button, Ghost, Modal, focusIfLost } from "./ui";

export type Place = { stationNumber: number; stationName: string; standNumber: number; bikeNumber: number; lat: number | null; lon: number | null };
export type Release = { place: Place; until: string };
export const BookingsContext = createContext<{ bookings: Booking[]; changed: () => void; unlocked: (tripId: string | null, bikeNumber: number, sentAt?: number) => void; released: (release: Release) => void; recheck: () => Promise<unknown>; email: string | null; riding: boolean; spent: () => void } | null>(null);
export const SignInContext = createContext<(() => void) | null>(null);

type Action = "book" | "unlock";
type Step = { kind: "start" } | { kind: "confirm"; action: Action } | { kind: "sending"; action: Action };

const signIn = "Connectez-vous pour réserver ou déverrouiller un vélo.";
const ACCOUNT_LOADING = "Votre compte n’est pas encore chargé. Réessayez dans un instant.";

function useNow(ticking: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

export function useSecondsLeft(until: string | null) {
  const now = useNow(until !== null);
  const end = until ? new Date(until).getTime() : NaN;
  return Number.isFinite(end) ? Math.max(0, Math.round((end - now) / 1_000)) : null;
}

export function useSecondsSince(since: string | null) {
  const now = useNow(since !== null);
  const start = since ? new Date(since).getTime() : NaN;
  return Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 1_000)) : null;
}

const pad = (value: number) => String(value).padStart(2, "0");

export function clock(seconds: number) {
  const hours = Math.floor(seconds / 3_600);
  const minutes = `${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
  return hours ? `${hours}:${minutes}` : minutes;
}

export function RedBanner({ icon: BannerIcon, seconds, label, title, detail, children }: { icon: Icon; seconds: number | null; label: string; title: string; detail: string | null; children?: ReactNode }) {
  return (
    <div className="booking-banner" role="group" aria-label={label}>
      <span className="booking-left"><span className="booking-clock"><BannerIcon size={17} weight="light" aria-hidden="true"/></span>{seconds != null ? <span className="booking-time">{clock(seconds)}</span> : null}</span>
      <span className="booking-where"><strong>{title}</strong>{detail ? <small>{detail}</small> : null}</span>
      {children ? <span className="booking-actions">{children}</span> : null}
    </div>
  );
}

export function OnRedPill({ icon: PillIcon, children, onClick }: { icon: Icon; children: ReactNode; onClick: () => void }) {
  return <Button className="button-on-red" onClick={onClick}><span className="eyebrow-icon"><PillIcon size={15} weight="light" aria-hidden="true"/></span>{children}</Button>;
}

function useKnownDistance(place: Place) {
  const [distance, setDistance] = useState<number | null>(null);
  useEffect(() => {
    if (place.lat == null || place.lon == null || !navigator.geolocation || !navigator.permissions) return;
    const target = { lat: place.lat, lon: place.lon };
    let live = true;
    void navigator.permissions.query({ name: "geolocation" }).then((status) => {
      if (status.state !== "granted" || !live) return;
      navigator.geolocation.getCurrentPosition((position) => { if (live) setDistance(haversine({ lat: position.coords.latitude, lon: position.coords.longitude }, target)); }, () => {}, { maximumAge: 120_000, timeout: 8_000 });
    }, () => {});
    return () => { live = false; };
  }, [place.lat, place.lon]);
  return distance;
}

function Confirm({ action, place, failure, uncertain, onCancel, onClose, onConfirm, onVerify, onOther, sending, waiting, checking, children }: { action: Action; place: Place; failure: Outcome | null; uncertain: boolean; onCancel: () => void; onClose: () => void; onConfirm: () => void; onVerify: () => void; onOther?: () => void; sending: boolean; waiting: boolean; checking: boolean; children: ReactNode }) {
  const distance = useKnownDistance(place);
  const far = warnsOfDistance(action, distance);
  if (failure && uncertain) return (
    <>
      <p key="check" ref={focusIfLost} tabIndex={-1} className="bike-action-question">{action === "book" ? "Vérifiez votre réservation" : "Vérifiez le déverrouillage"}</p>
      <p className="bike-action-note bike-action-warning" role="alert">{failure.message ?? "Vélo’v ne répond pas."}{action === "unlock" ? ` Regardez si le vélo est libéré à la borne ${place.standNumber} avant de recommencer.` : null}</p>
      {children ?? <p className="bike-action-note">La vérification peut prendre jusqu’à 2 minutes.</p>}
      <div className="bike-action-buttons"><Button variant="ghost" onClick={onClose}>Fermer</Button><Button pending={checking} onClick={onVerify}>Vérifier</Button></div>
    </>
  );
  if (failure) {
    const sameBike = !onOther || !refusesBike(failure);
    return (
      <>
        <p key="refused" ref={focusIfLost} tabIndex={-1} className="bike-action-question">{action === "book" ? "La réservation n’a pas abouti" : "Le déverrouillage n’a pas abouti"}</p>
        <p className="form-error" role="alert">{failure.message ?? "Vélo’v n’a pas accepté la demande."}</p>
        {children}
        {sameBike ? <div className="bike-action-buttons"><Button variant="ghost" disabled={sending} onClick={onClose}>Fermer</Button><Button pending={sending || waiting} onClick={onConfirm}>Réessayer</Button></div>
          : <div className="bike-action-buttons bike-action-start"><Button disabled={sending} onClick={onOther}>Choisir un autre vélo</Button><Button variant="ghost" pending={sending || waiting} onClick={onConfirm}>Réessayer</Button></div>}
      </>
    );
  }
  return (
    <>
      <p key="ask" ref={focusIfLost} tabIndex={-1} className="bike-action-question">{action === "book" ? "Réserver ce vélo ?" : `Déverrouiller le vélo ${place.bikeNumber} ?`}</p>
      {action === "book" ? <p className="bike-action-note">Vous gardez ce vélo pendant {BOOKING_MINUTES} minutes en échange de {BOOKING_POINTS} points.</p>
        : <><p className="bike-action-place">{place.stationName} · Borne {place.standNumber}</p><p className="bike-action-note bike-action-warning">Vous aurez ensuite {RELEASE_SECONDS} secondes pour appuyer sur le bouton de la borne {place.standNumber} et retirer le vélo.</p></>}
      {far ? <p className="bike-action-far" role="alert"><WarningIcon size={16} weight="bold" aria-hidden="true"/>Vous semblez être à plus de {RELEASE_DISTANCE} m de la station. Si quelqu’un d’autre prend le vélo, le trajet vous sera facturé.</p> : null}
      {children}
      <div className="bike-action-buttons">
        <Button variant="ghost" disabled={sending} onClick={onCancel}>Annuler</Button>
        <Button pending={sending || waiting} onClick={onConfirm}>Confirmer</Button>
      </div>
    </>
  );
}

function SecondRideStop({ second, onClose }: { second: ReturnType<typeof useSecondRide>; onClose: () => void }) {
  const { pass, unsure, failed, loading } = second;
  const again = unsure ? "Vérifier" : failed ? "Réessayer" : null;
  return (
    <>
      <p ref={focusIfLost} tabIndex={-1} className="bike-action-question">{unsure ? "Vérifiez votre invitation" : "Vous avez déjà un trajet en cours"}</p>
      {unsure ? <p className="bike-action-note bike-action-warning" role="alert">{unsure.message ?? "Vélo’v n’a pas confirmé votre invitation."}</p>
        : failed ? <p className="form-error" role="alert">Vos invitations n’ont pas pu être lues.</p>
          : <p className="bike-action-note bike-action-warning">{pass?.kind === "short" ? `Il vous manque ${formatCountSans(pass.missing)}\u00a0${pass.missing > 1 ? "points" : "point"} pour prendre un second vélo.`
            : pass?.kind === "held" ? "Votre dernière demande d’invitation n’a pas été confirmée. Vérifiez vos points avant de prendre un second vélo."
              : "Les invitations sont momentanément indisponibles. Terminez votre trajet avant de prendre un autre vélo."}</p>}
      {pass?.kind === "held" && !unsure && !failed ? <a className="text-link" href="#points" onClick={onClose}>Vérifier mes points</a> : null}
      {unsure ? <p className="bike-action-note">La vérification peut prendre jusqu’à 2 minutes.</p> : null}
      <div className="bike-action-buttons"><Button variant="ghost" onClick={onClose}>Fermer</Button>{again ? <Button pending={loading} onClick={() => void second.load()}>{again}</Button> : null}</div>
    </>
  );
}

function BookedUntil({ endsAt }: { endsAt: string | null }) {
  const left = useSecondsLeft(endsAt);
  if (!endsAt || left == null) return <strong>Ce vélo vous est réservé pendant {BOOKING_MINUTES} minutes</strong>;
  return <><strong>Ce vélo vous est réservé</strong><span className="bike-action-countdown"><ClockIcon size={15} weight="bold" aria-hidden="true"/>{left > 0 ? <>Il reste <span className="clock">{clock(left)}</span></> : "Votre réservation a expiré"}</span></>;
}

export function BikeActions({ place, booking = null, initial, dialog = false, onDone, onOther }: { place: Place; booking?: Booking | null; initial?: Action; dialog?: boolean; onDone: () => void; onOther?: () => void }) {
  const account = useContext(BookingsContext);
  const [chosen, setStep] = useState<Step>(initial ? { kind: "confirm", action: initial } : { kind: "start" });
  const [refused, setFailure] = useState<Outcome | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [maxed, setMaxed] = useState(false);
  const accountKey = useAccountKey(account?.email ?? "");
  const digest = account?.email ? accountKey : null;
  const keyOf = (action: Action) => digest ? `${action}:${digest}:${place.bikeNumber}` : null;
  const unlocking = useOperation(keyOf("unlock"));
  const reserving = useOperation(keyOf("book"));
  const wantsUnlock = chosen.kind !== "start" && chosen.action === "unlock";
  const held = unlocking ? { action: "unlock" as const, operation: unlocking } : reserving && !wantsUnlock ? { action: "book" as const, operation: reserving } : null;
  const bookedNow = booking !== null && reserving?.status === "uncertain";

  const reservingKey = keyOf("book");
  const reservingId = reserving?.id ?? "";
  useEffect(() => { if (bookedNow && reservingKey) { void operations.clear(reservingKey, reservingId); setFailure(null); setStep({ kind: "start" }); } }, [bookedNow, reservingKey, reservingId]);
  const pollId = account && unlocking?.status === "uncertain" ? unlocking.id : null;
  const pollAt = unlocking?.at ?? 0;
  useEffect(() => {
    if (!pollId) return;
    return pollUnlock(() => verify("unlock", false), pollAt);
  }, [pollId, pollAt]);
  const step: Step = held ? { kind: held.operation.status === "sending" ? "sending" : "confirm", action: held.action } : chosen;
  const failure = held ? held.operation.outcome : refused;
  const uncertainId = held?.operation.status === "uncertain" ? held.operation.id : null;
  const second = useSecondRide({ digest, wanted: wantsUnlock && held?.operation.status !== "uncertain" && (account?.riding === true || maxed), onSpent: () => account?.spent(), recheck: async () => account?.recheck() });
  const { pass } = second;
  const justSettled = useSettledPause(uncertainId ?? (second.unsure ? "invitation" : second.failed ? "unread" : null));
  const stopped = !held && !failure && !second.working && (second.failed || second.unsure !== null || pass !== null && !canConfirm(pass));

  if (!account) return <p className="bike-action-signin">{signIn}</p>;

  function finished(action: Action, { left, tripId }: Ride, sentAt: number | null) {
    account?.changed();
    if (action === "book") toaster.confirm(`Le vélo ${place.bikeNumber} vous est réservé${sentAt === null ? "" : ` pendant ${BOOKING_MINUTES}\u00a0minutes`} à la borne ${place.standNumber}.`);
    else {
      account?.unlocked(tripId, place.bikeNumber, sentAt ?? undefined);
      const until = sentAt === null ? null : releaseUntil(sentAt, left);
      if (until) account?.released({ place, until });
      else toaster.confirm(rideMessage(place.bikeNumber, tripId));
    }
    onDone();
  }

  async function send(action: Action) {
    if (justSettled()) return;
    setFailure(null);
    setNotice(null);
    const key = keyOf(action);
    if (!key || !digest) { setNotice(ACCOUNT_LOADING); return; }
    const stamp = sessionGate.stamp();
    if (action === "unlock" && second.failed) { void second.load(); return; }
    const invited = action === "unlock" && pass !== null;
    if (invited && !canConfirm(pass)) return;
    if (invited) {
      const prepared = await second.prepare(pass);
      if (!stamp.live()) return;
      if (!prepared.ready) {
        setNotice(prepared.notice);
        if (prepared.failure && !isUncertain(prepared.failure)) { setFailure(prepared.failure); void second.load(); }
        return;
      }
    }
    const sentAt = Date.now();
    let ride: Ride = { left: false, tripId: null };
    const outcome = await runOnce(operations, key, () => sendBikeAction(action, { ...place, account: account?.email ?? null, second: invited }), {
      keep: true, meta: { stationNumber: place.stationNumber, standNumber: place.standNumber, bikeNumber: place.bikeNumber, sentAt },
      confirmed: async (answer) => { if (action === "unlock") ride = await rideAfter("ongoing" in answer ? answer.ongoing ?? null : null, place.bikeNumber, sentAt, () => accountJson("/api/trips/current?history=1", tripCheckSchema, "", { [ACCOUNT_HEADER]: digest })); }
    });
    if (!stamp.live()) return;
    if (typeof outcome === "string") { setNotice(blockedMessage(outcome, operations.get(key) !== null)); return; }
    if (outcome.httpStatus === 401) { setStep({ kind: "sending", action }); await account?.recheck(); }
    if (!stamp.live()) return;
    if (outcome.ok) { finished(action, ride, sentAt); return; }
    setStep({ kind: "confirm", action });
    if (action === "unlock" && outcome.code === MAX_BIKES && !invited && !maxed) { setMaxed(true); if (account?.riding) void second.load(); return; }
    setFailure(outcome.code === "expired" ? { ...outcome, message: SESSION_RENEWED } : outcome);
    if (invited) void second.load();
    if (action === "book" && isUncertain(outcome)) account?.changed();
    if (action === "unlock" && isUncertain(outcome)) account?.unlocked(null, place.bikeNumber, sentAt);
  }

  async function verify(action: Action, asked = true): Promise<boolean> {
    const key = keyOf(action);
    if (!key || !digest) return true;
    const sender = { [ACCOUNT_HEADER]: digest };
    let tripId: string | null = null;
    const stamp = sessionGate.stamp();
    setChecking(true);
    setNotice(null);
    const settled = await settleHeld(operations, key, async (held) => {
      const bikeNumber = Number(held.meta.bikeNumber ?? place.bikeNumber);
      const sentAt = Number(held.meta.sentAt ?? held.at);
      const trips = () => accountJson("/api/trips/current?history=1", tripCheckSchema, "", sender);
      if (action === "book") return readBookingCheck(bikeNumber, sentAt, () => accountJson("/api/bookings", z.array(bookingSchema), "", sender), trips);
      const found = unlockCheck(await trips(), bikeNumber, sentAt);
      tripId = found.tripId;
      return found.check;
    });
    setChecking(false);
    if (!stamp.live()) return settled?.kind !== "uncertain";
    if (settled?.kind === "done") finished(action, { left: true, tripId }, null);
    else if (settled?.kind === "refused") {
      setFailure(settled.outcome);
      setStep({ kind: "confirm", action });
    } else if (settled && asked) setNotice(UNVERIFIED);
    return settled?.kind !== "uncertain";
  }

  return (
    <section className={dialog ? "bike-action bike-action-dialog" : "bike-action"} aria-label="Réserver ou déverrouiller">
      {step.kind === "start" ? (
        <>
          {booking ? <p className="bike-action-mine"><BookedUntil endsAt={booking.endsAt}/></p> : null}
          <div className="bike-action-buttons bike-action-start">
            {!booking ? <Button variant="secondary" onClick={() => setStep({ kind: "confirm", action: "book" })}><TimerIcon size={17} weight="light" aria-hidden="true"/>Réserver</Button> : null}
            <Button onClick={() => setStep({ kind: "confirm", action: "unlock" })}><LockOpenIcon size={17} weight="light" aria-hidden="true"/>Déverrouiller</Button>
          </div>
        </>
      ) : stopped ? <SecondRideStop second={second} onClose={onDone}/> : (
        <Confirm action={step.action} place={place} failure={failure} uncertain={held?.operation.status === "uncertain"} sending={step.kind === "sending" || second.working} waiting={second.loading} checking={checking} onVerify={() => void verify(step.action)} onOther={onOther} onCancel={() => { setFailure(null); setNotice(null); setStep({ kind: "start" }); }} onClose={onDone} onConfirm={() => void send(step.action)}>
          {notice ? <p className="form-error" role="alert">{notice}</p> : !failure && second.loading ? <p className="bike-action-note"><Ghost>Vous avez déjà un trajet en cours : ce vélo utilisera votre invitation.</Ghost></p>
            : pass && canConfirm(pass) && !second.loading ? <p className="bike-action-note bike-action-warning">{passNote(pass)}</p> : null}
        </Confirm>
      )}
    </section>
  );
}

export function placeOf(booking: Booking): Place | null {
  return booking.bikeNumber != null && booking.standNumber != null ? { stationNumber: booking.stationNumber, stationName: booking.stationName, standNumber: booking.standNumber, bikeNumber: booking.bikeNumber, lat: booking.lat, lon: booking.lon } : null;
}

export function BookingBanner({ booking, onUnlock }: { booking: Booking; onUnlock: () => void }) {
  const left = useSecondsLeft(booking.endsAt);
  const place = placeOf(booking);
  const where = [booking.bikeNumber != null ? `Vélo ${booking.bikeNumber}` : null, booking.standNumber != null ? `Borne ${booking.standNumber}` : null].filter(Boolean).join(" · ");
  if (left === 0) return <p className="booking-expired" role="status">Votre réservation a expiré. {booking.bikeNumber != null ? `Le vélo ${booking.bikeNumber}` : "Ce vélo"} est de nouveau disponible pour tout le monde.</p>;
  return (
    <RedBanner icon={ClockIcon} seconds={left} title={booking.stationName} detail={where || null} label={left != null ? `Vélo réservé, ${Math.ceil(left / 60)}\u00a0min restantes` : "Vélo réservé"}>
      {place ? <OnRedPill icon={LockOpenIcon} onClick={onUnlock}>Déverrouiller</OnRedPill> : null}
    </RedBanner>
  );
}

export function UnlockModal({ booking, onClose, onOther }: { booking: Booking; onClose: () => void; onOther: () => void }) {
  const place = placeOf(booking);
  const sending = useSending();
  if (!place) return null;
  return (
    <Modal titleId="booking-unlock-title" onClose={sending ? () => {} : onClose}>
      <div className="modal-heading">
        <h2 id="booking-unlock-title">Vélo {place.bikeNumber}</h2>
        <button className="icon-button" aria-label="Fermer" disabled={sending} onClick={onClose}><XIcon size={20} weight="light"/></button>
      </div>
      <BikeActions place={place} booking={booking} initial="unlock" dialog onDone={onClose} onOther={onOther}/>
    </Modal>
  );
}

const RING = 2 * Math.PI * 54;

export function ReleaseSheet({ release: { place, until }, riding, onClose }: { release: Release; riding: boolean; onClose: () => void }) {
  const left = useSecondsLeft(until) ?? 0;
  const gone = riding && !left;
  useEffect(() => { if (gone) onClose(); }, [gone, onClose]);
  return (
    <Modal titleId="release-title" onClose={onClose}>
      <div className="modal-heading">
        <h2 id="release-title">{left ? "Le vélo est déverrouillé" : "Le délai est dépassé"}</h2>
        <button className="icon-button" aria-label="Fermer" onClick={onClose}><XIcon size={20} weight="light"/></button>
      </div>
      <div className="release-ring" aria-hidden="true">
        <svg viewBox="0 0 120 120"><circle cx="60" cy="60" r="54"/><circle className="release-left" cx="60" cy="60" r="54" strokeDasharray={RING} strokeDashoffset={RING * (1 - left / RELEASE_SECONDS)}/></svg>
        <strong>{left}</strong><small>{left > 1 ? "secondes" : "seconde"}</small>
      </div>
      {left ? <p className="release-step">Appuyez sur le bouton de la <strong>borne {place.standNumber}</strong>, puis retirez le vélo {place.bikeNumber}.</p>
        : <p className="release-step">Si le vélo {place.bikeNumber} est resté accroché, relancez le déverrouillage.</p>}
      <p className="release-where">{place.stationName}</p>
      <div className="modal-actions"><Button onClick={onClose}>{left ? "J’ai mon vélo" : "J’ai compris"}</Button></div>
    </Modal>
  );
}

export function OngoingBanner({ trip, several = false, onFindStand, children }: { trip: Trip; several?: boolean; onFindStand: () => void; children?: ReactNode }) {
  const elapsed = useSecondsSince(trip.startedAt);
  const title = several && trip.bikeNumber !== null ? `Trajet avec le vélo ${trip.bikeNumber}` : "Trajet en cours";
  const since = trip.startedAt ? `Vélo pris à ${formatDate(trip.startedAt, { hour: "2-digit", minute: "2-digit" })}${trip.startStation ? ` à ${trip.startStation}` : ""}` : trip.startStation;
  return (
    <RedBanner icon={BicycleIcon} seconds={elapsed} title={title} detail={since} label={elapsed != null ? `${title} depuis ${Math.floor(elapsed / 60)}\u00a0min` : title}>
      <OnRedPill icon={LetterCirclePIcon} onClick={onFindStand}>Trouver une place</OnRedPill>
      {children}
    </RedBanner>
  );
}
