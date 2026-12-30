import { type Booking, BOOKING_MINUTES, type Outcome, RELEASE_DISTANCE, RELEASE_SECONDS, type Trip, bookResultSchema, unlockResultSchema } from "./models.ts";
import { type Check, HISTORY_LAG, networkFailure, routeFailure } from "./outcome.ts";
import type { TripCheck } from "./trip-end.ts";
import { ACCOUNT_HEADER, accountDigest, onceHeader } from "./operations.ts";

export const BIKE_ACTION_TIMEOUT = 60_000;
const MAYBE: Record<BikeAction, string> = {
  unlock: "Le vélo est peut-\u2060être déverrouillé.",
  book: "Le vélo est peut-\u2060être réservé."
};

export type BikeAction = "book" | "unlock";
type Target = { stationNumber: number; standNumber: number; bikeNumber: number; account?: string | null; second?: boolean };

export async function sendBikeAction(action: BikeAction, target: Target, send: typeof fetch = fetch, now: () => number = Date.now): Promise<Outcome & { ongoing?: Trip[] | null }> {
  const body = action === "book" ? { stationNumber: target.stationNumber, bikeNumber: target.bikeNumber } : { stationNumber: target.stationNumber, standNumber: target.standNumber, bikeNumber: target.bikeNumber, ...(target.second ? { second: true } : {}) };
  const startedAt = now();
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json", ...onceHeader() };
    if (target.account) headers[ACCOUNT_HEADER] = await accountDigest(target.account);
    const response = await send(action === "book" ? "/api/bookings" : "/api/unlock", { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(BIKE_ACTION_TIMEOUT) });
    const raw: unknown = await response.json().catch(() => null);
    const parsed = action === "book" ? bookResultSchema.safeParse(raw) : unlockResultSchema.safeParse(raw);
    return response.ok && parsed.success ? parsed.data : routeFailure(response.status, raw, `La réponse de Vélo’v n’a pas pu être lue. ${MAYBE[action]}`);
  } catch (error) {
    return networkFailure(`Le serveur ne répond pas. ${MAYBE[action]}`, error, startedAt, now());
  }
}

export function warnsOfDistance(action: BikeAction, distance: number | null): boolean {
  return action === "unlock" && distance !== null && distance > RELEASE_DISTANCE;
}

export function releaseUntil(sentAt: number, tripListed: boolean, now = Date.now()): string | null {
  const until = sentAt + RELEASE_SECONDS * 1_000;
  return until > now || !tripListed ? new Date(until).toISOString() : null;
}

export function rideOver({ place, until }: { place: { bikeNumber: number }; until: string }, trip: Trip | null): boolean {
  if (!trip?.endedAt || trip.bikeNumber !== place.bikeNumber) return false;
  return Date.parse(trip.endedAt) >= Date.parse(until) - RELEASE_SECONDS * 1_000;
}

export function rideMessage(bikeNumber: number, tripId: string | null) {
  return `Votre trajet avec le vélo ${bikeNumber} ${tripId === null ? "est terminé" : "a commencé"}.`;
}

export const START_SLACK = 5 * 60_000;
export const UNLOCK_POLLS = [2, 3, 5, 5, 5, 10, 10, 10, 10, 10];
const UNLOCK_MARKS = [...UNLOCK_POLLS.map((_, index) => UNLOCK_POLLS.slice(0, index + 1).reduce((sum, wait) => sum + wait, 0) * 1000), HISTORY_LAG];

export function pollUnlock(check: () => Promise<boolean>, at: number, now: () => number = Date.now): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const elapsed = now() - at;
  const upcoming = UNLOCK_MARKS.filter((mark) => mark > elapsed);
  const marks = upcoming.length ? upcoming : [elapsed];
  const next = (index: number) => {
    if (stopped || index >= marks.length) return;
    timer = setTimeout(async () => {
      if (stopped) return;
      const finished = await check().catch(() => false);
      if (!finished) next(index + 1);
    }, Math.max(0, marks[index] - (now() - at)));
  };
  next(0);
  return () => { stopped = true; clearTimeout(timer); };
}

export function riddenSince(trip: Trip, bikeNumber: number | null, sentAt: number): boolean {
  if (trip.bikeNumber !== bikeNumber || !trip.startedAt || Date.parse(trip.startedAt) < sentAt - START_SLACK) return false;
  return !trip.endedAt || Date.parse(trip.endedAt) >= sentAt;
}

export function unlockCheck(trips: TripCheck, bikeNumber: number, sentAt: number): { check: Check; tripId: string | null } {
  if (trips.ongoing === null) return { check: "unknown", tripId: null };
  const riding = trips.ongoing.find((trip) => trip.bikeNumber === bikeNumber);
  if (riding) return { check: "applied", tripId: riding.id };
  const finished = trips.recent ?? (trips.latest ? [trips.latest] : []);
  const ridden = finished.filter((trip) => riddenSince(trip, bikeNumber, sentAt));
  if (ridden.some((trip) => trip.endedAt || trip.status !== "ERROR")) return { check: "applied", tripId: null };
  const unread = trips.ongoing.length > 0 && !trips.recent;
  if (unread || trips.ongoing.some((trip) => trip.bikeNumber === null) || ridden.length || finished.some((trip) => riddenSince(trip, null, sentAt))) return { check: "unknown", tripId: null };
  return { check: "unchanged", tripId: null };
}

export type Ride = { left: boolean; tripId: string | null };

export async function rideAfter(ongoing: Trip[] | null, bikeNumber: number, sentAt: number, read: () => Promise<TripCheck>, now: () => number = Date.now): Promise<Ride> {
  const ride = (trips: TripCheck) => { const { check, tripId } = unlockCheck(trips, bikeNumber, sentAt); return { left: check === "applied", tripId }; };
  const listed = ride({ ongoing, latest: null });
  if (listed.left || now() < sentAt + RELEASE_SECONDS * 1_000) return listed;
  const trips = await read().catch(() => null);
  return trips ? ride(trips) : listed;
}

export function bookingCheck(bookings: Booking[] | null, bikeNumber: number, sentAt: number, now = Date.now()): Check {
  if (bookings === null) return "unknown";
  if (bookings.some((booking) => booking.bikeNumber === bikeNumber)) return "applied";
  if (bookings.some((booking) => booking.bikeNumber === null)) return "unknown";
  return now - sentAt >= BOOKING_MINUTES * 60_000 ? "lapsed" : "unchanged";
}

export function bookingRuns({ endsAt }: Pick<Booking, "endsAt">, now = Date.now()): boolean {
  return endsAt === null || !(Date.parse(endsAt) <= now);
}

export async function readBookingCheck(bikeNumber: number, sentAt: number, bookings: () => Promise<Booking[]>, trips: () => Promise<TripCheck>, now: () => number = Date.now): Promise<Check> {
  const check = bookingCheck(await bookings(), bikeNumber, sentAt, now());
  if (check !== "unchanged") return check;
  const ridden = unlockCheck(await trips(), bikeNumber, sentAt).check;
  return ridden === "applied" ? "lapsed" : ridden;
}
