import { z } from "zod";
import { type Outcome, type RateBody, type Trip, canRate, outcomeSchema, tripSchema } from "./models.ts";
import { HISTORY_LAG, networkFailure, routeFailure } from "./outcome.ts";
import { riddenSince } from "./bike-action.ts";
import { ACCOUNT_HEADER, onceHeader } from "./operations.ts";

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
    response = await send(`/api/trips/${encodeURIComponent(tripId)}/rate`, { method: "POST", headers: { "Content-Type": "application/json", [ACCOUNT_HEADER]: account, ...onceHeader() }, body: JSON.stringify({ bikeNumber, ...starVote(stars) }), signal: AbortSignal.timeout(35_000) });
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

const isFinished = (trip: Trip): trip is Trip & { endedAt: string } => trip.status === "FINISHED" && trip.endedAt !== null;

export function latestFinished(trips: Trip[]): Trip | null {
  let latest: Trip | null = null;
  for (const trip of trips) {
    if (!isFinished(trip)) continue;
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

export const RECENT_TRIPS = 20;
export const tripCheckSchema = z.object({ ongoing: z.array(tripSchema).nullable(), latest: tripSchema.nullable(), recent: z.array(tripSchema).optional() });
export type TripCheck = z.infer<typeof tripCheckSchema>;

export function sameTrips(left: Trip[] | null, right: Trip[]): boolean {
  return left !== null && left.length === right.length && right.every((trip) => left.some((known) => known.id === trip.id));
}

export function createLateEnds() {
  const waiting = new Set<string>();
  return {
    wait(tripId: string) { waiting.add(tripId); },
    shown(trips: Trip[] | null): Trip[] { return (trips ?? []).filter((trip) => waiting.delete(trip.id)); },
    clear() { waiting.clear(); }
  };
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
type Unlock = { bikeNumber: number | null; since: number; asked: number };

function endedSince(unlock: Unlock, trip: Trip): boolean {
  return unlock.bikeNumber !== null && riddenSince(trip, unlock.bikeNumber, unlock.since);
}

export function createDockWatch({ check, docked, listed, visible, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }: DockWatchDeps) {
  const announced = new Set<string>();
  let rides: ReadonlyMap<string, number | null> = new Map();
  let unlocks: Unlock[] = [];
  let unread: Unlock[] = [];
  let startedAt = 0;
  let answeredAt = 0;
  let listeningSince = 0;
  let timer: Timer | null = null;
  let inFlight = false;
  let generation = 0;
  let interval = WATCH_INTERVAL;
  let nextCheckAt: number | null = null;
  let resting = false;

  const active = () => rides.size > 0 || unlocks.length > 0;
  function cancel() {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }
  function restart() {
    startedAt = now();
    resting = false;
  }
  function stop() {
    resting = false;
    rides = new Map();
    unlocks = [];
    unread = [];
    generation += 1;
    interval = WATCH_INTERVAL;
    nextCheckAt = null;
    cancel();
  }
  function schedule(delay = interval) {
    cancel();
    if (!active() || resting) return;
    nextCheckAt = now() + delay;
    if (!inFlight) timer = setTimer(() => void tick(), delay);
  }

  async function tick() {
    timer = null;
    if (!active() || inFlight || !visible()) return;
    if (now() - startedAt >= WATCH_CAP) { resting = true; return; }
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
    const ended = new Set<string>();
    const seen = new Map<string, number | null>(ongoing.filter((trip) => !announced.has(trip.id)).map((trip) => [trip.id, null]));
    for (const [id, missing] of rides) {
      if (seen.has(id)) continue;
      const since = missing ?? now();
      if (latest?.id === id || now() - since >= HISTORY_LAG) ended.add(id); else seen.set(id, since);
    }
    rides = seen;
    const finished = [...(latest ? [latest] : []), ...(answer?.recent ?? [])].filter(isFinished);
    if (now() - answeredAt > UNLOCK_GRACE) listeningSince = now();
    answeredAt = now();
    const sentBefore = [...unread, ...unlocks];
    for (const trip of finished) if (!seen.has(trip.id) && !announced.has(trip.id) && sentBefore.some((sent) => endedSince(sent, trip))) ended.add(trip.id);
    const expired = (sent: Unlock) => now() - sent.asked >= UNLOCK_GRACE && (now() - listeningSince >= HISTORY_LAG || finished.some((trip) => endedSince(sent, trip)));
    unread = answer?.recent ? [] : [...unread, ...unlocks.filter(expired)];
    unlocks = unlocks.filter((sent) => !expired(sent));
    if (active()) schedule(); else stop();
    listed?.(ongoing);
    for (const id of ended) { announced.add(id); docked(id, finished.find((trip) => trip.id === id) ?? latest); }
  }

  return {
    follow(tripId: string | null, bikeNumber: number | null = null, sentAt = now()) {
      const fresh = tripId !== null && !rides.has(tripId) && !announced.has(tripId);
      const unlocked = tripId === null || bikeNumber !== null;
      if (!fresh && !unlocked) {
        if (resting) restart();
        if (timer === null && !inFlight) schedule();
        return;
      }
      if (!active()) answeredAt = now();
      if (unlocked || resting || !active()) restart();
      if (fresh) rides = new Map(rides).set(tripId, null);
      if (unlocked) {
        const before = unlocks.find((sent) => sent.bikeNumber === bikeNumber);
        unlocks = [...unlocks.filter((sent) => sent !== before), { bikeNumber, since: before?.since ?? sentAt, asked: now() }];
      }
      generation += 1;
      interval = WATCH_INTERVAL;
      schedule(tripId !== null && bikeNumber !== null ? 0 : interval);
    },
    visibilityChanged() {
      if (visible()) restart();
      if (!active() || inFlight) return;
      cancel();
      if (!visible()) return;
      const wait = nextCheckAt === null ? 0 : nextCheckAt - now();
      if (wait > 0) schedule(wait); else void tick();
    },
    accountRead() {
      if (!resting || !active()) return;
      restart();
      schedule(0);
    },
    stop,
    get active() { return active() && !resting; }
  };
}
