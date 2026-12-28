import { z } from "zod";
import { type Outcome, type RateBody, type Trip, canRate, outcomeSchema, tripSchema } from "./models.ts";
import { networkFailure, routeFailure } from "./outcome.ts";
import { START_SLACK } from "./bike-action.ts";
import { ACCOUNT_HEADER } from "./operations.ts";

export type Stars = 1 | 2 | 3 | 4 | 5;
export type Vote = Omit<RateBody, "bikeNumber">;

export function starVote(stars: Stars): Vote {
  if (stars >= 4) return { recommended: true, rating: null };
  return { recommended: false, rating: stars === 1 ? 30 : 60 };
}

export const starLabels: Record<Stars, string> = { 5: "Parfait", 4: "Bien", 3: "Moyen", 2: "Décevant", 1: "À réparer" };

const notSent = "Vélo’v ne répond pas. La note a peut-\u2060être été enregistrée.";

export async function sendStars(tripId: string, bikeNumber: number, stars: Stars, account: string, send: typeof fetch = fetch): Promise<Outcome> {
  let response: Response;
  const startedAt = Date.now();
  try {
    response = await send(`/api/trips/${encodeURIComponent(tripId)}/rate`, { method: "POST", headers: { "Content-Type": "application/json", [ACCOUNT_HEADER]: account }, body: JSON.stringify({ bikeNumber, ...starVote(stars) }), signal: AbortSignal.timeout(35_000) });
  } catch (error) {
    return networkFailure(notSent, error, startedAt);
  }
  const body: unknown = await response.json().catch(() => null);
  if (response.ok && z.object({ rated: z.literal(true) }).safeParse(body).success) return { ok: true, httpStatus: response.status, transactionState: null, code: null, message: null, detail: null };
  const upstream = outcomeSchema.safeParse(body);
  if (response.ok && upstream.success && !upstream.data.ok) return upstream.data;
  return routeFailure(response.status, body, notSent);
}

type Store = Pick<Storage, "getItem" | "setItem">;
const dismissedKey = (tripId: string) => `velov:trip-ended:v1:${tripId}`;

export function dismissTrip(storage: Store | null, tripId: string) {
  try { storage?.setItem(dismissedKey(tripId), "1"); } catch {}
}

export function wasDismissed(storage: Store | null, tripId: string) {
  try { return storage ? storage.getItem(dismissedKey(tripId)) !== null : false; } catch { return false; }
}

export function latestFinished(trips: Trip[]): Trip | null {
  let latest: Trip | null = null;
  for (const trip of trips) {
    if (trip.status !== "FINISHED" || !trip.endedAt) continue;
    if (!latest || Date.parse(trip.endedAt) > Date.parse(latest.endedAt!)) latest = trip;
  }
  return latest;
}

export function tripToGreet(trips: Trip[], storage: Store | null, now = Date.now()): Trip | null {
  const latest = latestFinished(trips);
  return latest && canRate(latest, now) && !wasDismissed(storage, latest.id) ? latest : null;
}

export function greetingOf(data: { trips: Trip[] | null; ongoing: Trip[] | null }, storage: Store | null, now = Date.now()): { done: boolean; trip: Trip | null } {
  if (data.trips === null || data.ongoing === null) return { done: false, trip: null };
  if (data.ongoing.length) return { done: true, trip: null };
  return { done: true, trip: tripToGreet(data.trips, storage, now) };
}

export const tripCheckSchema = z.object({ ongoing: z.array(tripSchema).nullable(), latest: tripSchema.nullable() });
export type TripCheck = z.infer<typeof tripCheckSchema>;

export function sameTrips(left: Trip[] | null, right: Trip[]): boolean {
  return left !== null && left.length === right.length && left.every((trip, index) => trip.id === right[index].id);
}

export const WATCH_INTERVAL = 20_000;
export const WATCH_CAP = 3 * 3_600_000;
export const UNLOCK_GRACE = 2 * 60_000;
export const WATCH_BACKOFF_CAP = 2 * 60_000;

type Timer = ReturnType<typeof setTimeout>;
export type DockWatchDeps = {
  check: () => Promise<TripCheck>;
  docked: (tripId: string, latest: Trip | null) => void;
  listed?: (ongoing: Trip[]) => void;
  visible: () => boolean;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => Timer;
  clearTimer?: (timer: Timer) => void;
};
type Unlock = { bikeNumber: number | null; since: number; asked: number; before: ReadonlySet<string> };

function startedBy(unlock: Unlock, trip: Trip): boolean {
  return !unlock.before.has(trip.id) && (unlock.bikeNumber === null || trip.bikeNumber === null || trip.bikeNumber === unlock.bikeNumber);
}
function endedSince(unlock: Unlock, trip: Trip): boolean {
  return !unlock.before.has(trip.id) && unlock.bikeNumber !== null && trip.bikeNumber === unlock.bikeNumber && trip.startedAt !== null && Date.parse(trip.startedAt) >= unlock.since - START_SLACK;
}

export function createDockWatch({ check, docked, listed, visible, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }: DockWatchDeps) {
  const announced = new Set<string>();
  let rides: ReadonlySet<string> = new Set();
  let unlock: Unlock | null = null;
  let startedAt = 0;
  let timer: Timer | null = null;
  let inFlight = false;
  let generation = 0;
  let interval = WATCH_INTERVAL;
  let nextCheckAt: number | null = null;

  const active = () => rides.size > 0 || unlock !== null;
  function cancel() {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }
  function stop() {
    rides = new Set();
    unlock = null;
    generation += 1;
    interval = WATCH_INTERVAL;
    nextCheckAt = null;
    cancel();
  }
  function schedule(delay = interval) {
    cancel();
    if (!active()) return;
    nextCheckAt = now() + delay;
    if (!inFlight) timer = setTimer(() => void tick(), delay);
  }

  async function tick() {
    timer = null;
    if (!active() || inFlight || !visible()) return;
    if (now() - startedAt >= WATCH_CAP) return stop();
    const sent = generation;
    inFlight = true;
    let answer: TripCheck | null = null;
    try { answer = await check(); } catch {}
    finally { inFlight = false; }
    if (sent !== generation) {
      if (timer === null) schedule(Math.max(0, (nextCheckAt ?? now()) - now()));
      return;
    }
    const ongoing = answer?.ongoing;
    interval = ongoing ? WATCH_INTERVAL : Math.min(interval * 2, WATCH_BACKOFF_CAP);
    if (!ongoing) return schedule();
    const latest = answer?.latest ?? null;
    const ended = new Set([...rides].filter((id) => !ongoing.some((trip) => trip.id === id)));
    rides = new Set(ongoing.map((trip) => trip.id).filter((id) => !announced.has(id)));
    if (unlock) {
      const asked = unlock;
      if (ongoing.some((trip) => rides.has(trip.id) && startedBy(asked, trip))) unlock = null;
      else if (latest && !announced.has(latest.id) && endedSince(asked, latest)) { ended.add(latest.id); unlock = null; }
      else if (now() - asked.asked >= UNLOCK_GRACE) unlock = null;
    }
    if (active()) schedule(); else stop();
    listed?.(ongoing);
    for (const id of ended) { announced.add(id); docked(id, latest); }
  }

  return {
    follow(tripId: string | null, bikeNumber: number | null = null, sentAt = now()) {
      if (tripId !== null && (rides.has(tripId) || announced.has(tripId))) {
        if (timer === null && !inFlight) schedule();
        return;
      }
      if (tripId === null || !active()) startedAt = now();
      if (tripId !== null) rides = new Set([...rides, tripId]);
      else {
        const again = unlock?.bikeNumber === bikeNumber ? unlock : null;
        unlock = { bikeNumber, since: again?.since ?? sentAt, asked: now(), before: again?.before ?? rides };
      }
      generation += 1;
      interval = WATCH_INTERVAL;
      schedule(tripId !== null && bikeNumber !== null ? 0 : interval);
    },
    visibilityChanged() {
      if (!active() || inFlight) return;
      cancel();
      if (!visible()) return;
      const wait = nextCheckAt === null ? 0 : nextCheckAt - now();
      if (wait > 0) schedule(wait); else void tick();
    },
    stop,
    get active() { return active(); }
  };
}
