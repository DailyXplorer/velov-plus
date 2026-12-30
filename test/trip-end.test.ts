import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Trip, rateBodySchema } from "../lib/models.ts";
import { type Stars, type TripCheck, UNLOCK_GRACE, WATCH_BACKOFF_CAP, WATCH_CAP, WATCH_INTERVAL, createDockWatch, createLateEnds, dismissTrip, greetingOf, sameTrips, sendStars, starLabels, tripToGreet, wasDismissed } from "../lib/trip-end.ts";
import { HISTORY_LAG, isUncertain } from "../lib/outcome.ts";
import { SENDING_LIMIT, createOperations, runOnce, settleHeld } from "../lib/operations.ts";

const now = Date.parse("2026-10-29T12:00:00Z");
const trip = (id: string, endedAt: string | null, extra: Partial<Trip> = {}): Trip => ({
  id, status: "FINISHED", startedAt: endedAt, endedAt, startStation: "Bellecour", endStation: "Part-Dieu", startStationNumber: 2002, endStationNumber: 3001,
  startStand: 1, endStand: 12, distance: 2_200, bikeNumber: 20449, bikeType: "mechanical", duration: 12, price: 0, fullPrice: 0, discount: 0,
  pointsEarned: 0, pointsSpent: 0, litigious: false, isRated: false, token: null, origin: null, ...extra
});

function recorder(status: number, answer: unknown = { rated: true }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const send = (async (url: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(url), init: init ?? {} }); return Response.json(answer, { status }); }) as typeof fetch;
  return { calls, send };
}

test("stars map to Vélo’v’s three levels: 5-4 recommend, 3-2 rate 60, 1 rates 30", async () => {
  const expected: Record<Stars, unknown> = {
    5: { bikeNumber: 20449, recommended: true, rating: null }, 4: { bikeNumber: 20449, recommended: true, rating: null },
    3: { bikeNumber: 20449, recommended: false, rating: 60 }, 2: { bikeNumber: 20449, recommended: false, rating: 60 },
    1: { bikeNumber: 20449, recommended: false, rating: 30 }
  };
  for (const stars of [1, 2, 3, 4, 5] as const) {
    const { calls, send } = recorder(200);
    assert.equal((await sendStars("trip-1", 20449, stars, "a".repeat(64), send)).ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "/api/trips/trip-1/rate");
    assert.equal(calls[0].init.method, "POST");
    const body: unknown = JSON.parse(String(calls[0].init.body));
    assert.deepEqual(body, expected[stars], `${stars} stars`);
    assert.deepEqual(rateBodySchema.parse(body), body);
  }
  assert.deepEqual(Object.values(starLabels), ["À réparer", "Décevant", "Moyen", "Bien", "Parfait"]);
});

test("a failed note is sent once and comes back with its message, status and code", async () => {
  const { calls, send } = recorder(502, { error: "Vélo’v n’a pas confirmé la note.", code: "unavailable" });
  const failed = await sendStars("trip-1", 20449, 1, "a".repeat(64), send);
  assert.deepEqual([failed.ok, failed.httpStatus, failed.code, failed.message], [false, 502, "unavailable", "Vélo’v n’a pas confirmé la note."]);
  assert.equal(isUncertain(failed), true);
  assert.equal(calls.length, 1);
  const offline = (async () => { throw new TypeError("offline"); }) as typeof fetch;
  const lost = await sendStars("trip-1", 20449, 5, "a".repeat(64), offline);
  assert.deepEqual([lost.ok, lost.httpStatus, lost.message, isUncertain(lost)], [false, 0, "Vélo’v ne répond pas. La note a peut-\u2060être été enregistrée.", true]);
  const silent = await sendStars("trip-1", 20449, 5, "a".repeat(64), (async () => new Response("<html>", { status: 503 })) as typeof fetch);
  assert.deepEqual([silent.message, isUncertain(silent)], ["Vélo’v ne répond pas. La note a peut-\u2060être été enregistrée.", true]);
  assert.doesNotMatch(String(silent.message), /Réessayez|pas pu être envoyée/);
});

function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), values };
}

test("on load, the latest finished trip is offered until it is dismissed, and the dismissal sticks per trip", () => {
  const storage = memoryStorage();
  const older = trip("older", "2026-10-29T10:30:00Z");
  const latest = trip("latest", "2026-10-29T11:00:00Z");
  assert.equal(tripToGreet([older, latest], storage, now)?.id, "latest");
  dismissTrip(storage, "latest");
  assert.equal(wasDismissed(storage, "latest"), true);
  assert.equal(wasDismissed(storage, "older"), false);
  assert.equal(tripToGreet([older, latest], storage, now), null);
  assert.equal(tripToGreet([trip("next", "2026-10-29T11:30:00Z"), latest], storage, now)?.id, "next");
});

test("nothing is offered for a rated, old, bikeless or unfinished latest trip, nor without working storage", () => {
  const storage = memoryStorage();
  assert.equal(tripToGreet([trip("a", "2026-10-29T11:00:00Z", { isRated: true })], storage, now), null);
  assert.equal(tripToGreet([trip("a", "2026-10-29T08:59:00Z")], storage, now), null);
  assert.equal(tripToGreet([trip("a", "2026-10-29T11:00:00Z", { bikeNumber: null })], storage, now), null);
  assert.equal(tripToGreet([trip("a", "2026-10-29T11:00:00Z", { status: "ERROR" })], storage, now), null);
  assert.equal(tripToGreet([], storage, now), null);
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.doesNotThrow(() => dismissTrip(broken, "a"));
  assert.equal(wasDismissed(broken, "a"), false);
});

function harness() {
  let clock = now;
  let visible = true;
  const timers: { at: number; run: () => void; id: number }[] = [];
  let nextId = 0;
  const pending: { resolve: (value: TripCheck) => void; reject: (error: Error) => void }[] = [];
  const docked: { tripId: string; latest: Trip | null }[] = [];
  const listed: string[][] = [];
  let checks = 0;
  const watch = createDockWatch({
    check: () => { checks += 1; return new Promise<TripCheck>((resolve, reject) => pending.push({ resolve, reject })); },
    docked: (tripId, latest) => docked.push({ tripId, latest }),
    listed: (ongoing) => listed.push(ongoing.map((item) => item.id)),
    visible: () => visible,
    now: () => clock,
    setTimer: (run, ms) => { const id = nextId++; timers.push({ at: clock + ms, run, id }); return id as unknown as ReturnType<typeof setTimeout>; },
    clearTimer: (timer) => { const index = timers.findIndex((item) => item.id === (timer as unknown as number)); if (index >= 0) timers.splice(index, 1); }
  });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  return {
    watch, docked, listed, timers,
    get checks() { return checks; },
    get inFlight() { return pending.length; },
    async advance(ms: number) {
      const until = clock + ms;
      for (;;) {
        timers.sort((left, right) => left.at - right.at);
        const due = timers[0];
        if (!due || due.at > until) break;
        timers.shift();
        clock = due.at;
        due.run();
        await flush();
      }
      clock = until;
    },
    async answer(value: TripCheck | Error) {
      const next = pending.shift()!;
      if (value instanceof Error) next.reject(value); else next.resolve(value);
      await flush();
    },
    async setVisible(value: boolean) { visible = value; watch.visibilityChanged(); await flush(); }
  };
}
const riding = (id: string): TripCheck => ({ ongoing: [trip(id, null, { status: "STARTED" })], latest: null });
const none = (latest: Trip | null = null): TripCheck => ({ ongoing: [], latest });
const over = (id: string, extra: Partial<Trip> = {}) => none(trip(id, "2026-10-29T12:00:30Z", extra));

test("without an ongoing trip the watch sends nothing, ever", async () => {
  const h = harness();
  await h.advance(4 * 3_600_000);
  await h.setVisible(false);
  await h.setVisible(true);
  assert.equal(h.checks, 0);
  assert.equal(h.timers.length, 0);
});

test("a ride is checked every 20 s, and docking fires once and stops the watch", async () => {
  const h = harness();
  h.watch.follow("ride");
  await h.advance(WATCH_INTERVAL - 1);
  assert.equal(h.checks, 0);
  await h.advance(1);
  assert.equal(h.checks, 1);
  await h.answer(riding("ride"));
  await h.advance(WATCH_INTERVAL);
  assert.equal(h.checks, 2);
  const finished = trip("ride", "2026-10-29T12:00:30Z");
  await h.answer(none(finished));
  assert.deepEqual(h.docked, [{ tripId: "ride", latest: finished }]);
  assert.equal(h.watch.active, false);
  await h.advance(3_600_000);
  await h.setVisible(true);
  assert.equal(h.checks, 2);
  assert.equal(h.docked.length, 1);
});

test("never more than one check in flight, even when the page comes back meanwhile", async () => {
  const h = harness();
  h.watch.follow("ride");
  await h.advance(WATCH_INTERVAL);
  assert.equal(h.inFlight, 1);
  await h.setVisible(true);
  await h.setVisible(true);
  h.watch.follow("ride");
  await h.advance(5 * WATCH_INTERVAL);
  assert.equal(h.checks, 1);
  assert.equal(h.inFlight, 1);
  await h.answer(riding("ride"));
  await h.advance(WATCH_INTERVAL);
  assert.equal(h.checks, 2);
});

test("a hidden page pauses the watch; coming back checks at once", async () => {
  const h = harness();
  h.watch.follow("ride");
  await h.setVisible(false);
  await h.advance(10 * WATCH_INTERVAL);
  assert.equal(h.checks, 0);
  await h.setVisible(true);
  assert.equal(h.checks, 1);
  await h.answer(over("ride"));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["ride"]);
});

test("a failed or unreadable check keeps watching; the watch gives up after 3 hours", async () => {
  const h = harness();
  h.watch.follow("ride");
  await h.advance(WATCH_INTERVAL);
  await h.answer(new Error("offline"));
  await h.advance(2 * WATCH_INTERVAL);
  await h.answer({ ongoing: null, latest: null });
  assert.equal(h.docked.length, 0);
  for (let elapsed = 3 * WATCH_INTERVAL; elapsed < WATCH_CAP; elapsed += WATCH_INTERVAL) {
    await h.advance(WATCH_INTERVAL);
    if (h.inFlight) await h.answer(riding("ride"));
  }
  const sent = h.checks;
  await h.advance(WATCH_INTERVAL);
  assert.equal(h.inFlight, 0);
  assert.equal(h.watch.active, false);
  assert.ok(sent <= WATCH_CAP / WATCH_INTERVAL, String(sent));
});

test("a bike docked more than 3 hours after the last check is seen as soon as the page comes back", async () => {
  const h = harness();
  h.watch.follow("ride");
  await h.advance(WATCH_INTERVAL);
  await h.answer(riding("ride"));
  await h.setVisible(false);
  await h.advance(WATCH_CAP + 30 * 60_000);
  await h.setVisible(true);
  assert.equal(h.inFlight, 1);
  await h.answer(riding("ride"));
  assert.equal(h.watch.active, true, "three more hours from the return");
  await h.advance(WATCH_INTERVAL);
  await h.answer(over("ride"));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["ride"]);
});

test("a watch that rested after 3 hours on screen starts again when the page comes back or the account is read again", async () => {
  for (const wake of [async (h: ReturnType<typeof harness>) => { await h.setVisible(false); await h.setVisible(true); }, async (h: ReturnType<typeof harness>) => { h.watch.follow("ride"); await h.advance(WATCH_INTERVAL); }]) {
    const h = harness();
    h.watch.follow("ride");
    while (h.watch.active) { await h.advance(WATCH_INTERVAL); if (h.inFlight) await h.answer(riding("ride")); }
    const sent = h.checks;
    await h.advance(10 * WATCH_INTERVAL);
    assert.equal(h.checks, sent, "nothing is sent while it rests");
    await wake(h);
    assert.equal(h.checks, sent + 1);
    await h.answer(over("ride"));
    assert.deepEqual(h.docked.map((item) => item.tripId), ["ride"]);
    assert.equal(h.watch.active, false);
  }
});

test("after an unlock, the watch waits for the trip to show up, then for it to end", async () => {
  const h = harness();
  h.watch.follow(null);
  await h.advance(WATCH_INTERVAL);
  await h.answer(none());
  assert.equal(h.docked.length, 0);
  await h.advance(WATCH_INTERVAL);
  await h.answer(riding("fresh"));
  await h.advance(WATCH_INTERVAL);
  await h.answer(over("fresh"));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["fresh"]);
});

test("every reading gives the ongoing trips, so the banner never depends on the account being read again", async () => {
  const h = harness();
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  await h.answer(none());
  await h.advance(WATCH_INTERVAL);
  await h.answer(riding("fresh"));
  await h.advance(WATCH_INTERVAL);
  await h.answer(new Error("offline"));
  await h.advance(2 * WATCH_INTERVAL);
  await h.answer(riding("fresh"));
  assert.deepEqual(h.listed, [[], ["fresh"], ["fresh"]]);
  assert.equal(sameTrips([trip("fresh", null)], [trip("fresh", null)]), true);
  assert.equal(sameTrips([], [trip("fresh", null)]), false);
  assert.equal(sameTrips([trip("fresh", null), trip("other", null)], [trip("fresh", null)]), false);
  assert.equal(sameTrips([trip("fresh", null), trip("other", null)], [trip("other", null), trip("fresh", null)]), true, "the banner keeps its ride when only the order changes");
  assert.equal(sameTrips([trip("other", null)], [trip("fresh", null)]), false);
  assert.equal(sameTrips(null, []), false, "trips that could not be read are not an empty list");
  assert.match(readFileSync("components/companion.tsx", "utf8"), /listed: \(ongoing\) => \{\n\s+const riding = ongoing\.filter\(\(trip\) => !dockedTrips\.current\.has\(trip\.id\)\);\n\s+setState\(\(current\) => current\.kind !== "ready" \|\| sameTrips\(current\.data\.ongoing, riding\) \? current/);
});

test("an unlock that already names its trip reads it at once", async () => {
  const h = harness();
  h.watch.follow("fresh", 20449);
  await h.advance(0);
  assert.equal(h.checks, 1);
  h.watch.follow("fresh");
  await h.answer(riding("fresh"));
  assert.deepEqual(h.listed, [["fresh"]]);
  await h.advance(WATCH_INTERVAL);
  assert.equal(h.checks, 2);
});

test("a second bike unlocked before the end of the first ride is seen: both rides are followed", async () => {
  const h = harness();
  h.watch.follow("first");
  await h.advance(WATCH_INTERVAL);
  await h.answer(riding("first"));
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  await h.answer(none(trip("first", "2026-10-29T12:00:30Z", { bikeNumber: 11111 })));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["first"]);
  assert.equal(h.watch.active, true, "the second bike is still in its dock");
  await h.advance(WATCH_INTERVAL);
  await h.answer({ ongoing: [trip("second", null, { bikeNumber: 20449 })], latest: null });
  await h.advance(WATCH_INTERVAL);
  await h.answer(over("second"));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["first", "second"]);
  while (h.watch.active) { await h.advance(WATCH_INTERVAL); if (h.inFlight) await h.answer(over("second")); }
  assert.equal(h.docked.length, 2);
});

test("the ride that is ending does not answer for its own bike unlocked again", async () => {
  const h = harness();
  const first = trip("first", null, { bikeNumber: 20449 });
  h.watch.follow("first");
  await h.advance(WATCH_INTERVAL);
  await h.answer({ ongoing: [first], latest: null });
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  await h.answer({ ongoing: [first], latest: null });
  await h.advance(WATCH_INTERVAL);
  await h.answer(none({ ...first, startedAt: "2026-10-29T11:59:00Z", endedAt: "2026-10-29T12:00:10Z" }));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["first"]);
  assert.equal(h.watch.active, true, "the second unlock is still waited for");
});

test("an unlock starts the three hours again", async () => {
  const h = harness();
  h.watch.follow("ride");
  for (let elapsed = WATCH_INTERVAL; elapsed < WATCH_CAP; elapsed += WATCH_INTERVAL) { await h.advance(WATCH_INTERVAL); await h.answer(riding("ride")); }
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  assert.equal(h.inFlight, 1);
});

test("a ride replaced by another one between two readings is announced once the history can show it", async () => {
  const h = harness();
  h.watch.follow("first");
  await h.advance(WATCH_INTERVAL);
  await h.answer(riding("second"));
  assert.equal(h.docked.length, 0, "the history is not read while a ride goes on");
  assert.deepEqual(h.listed, [["second"]]);
  for (let elapsed = 0; elapsed < HISTORY_LAG; elapsed += WATCH_INTERVAL) { await h.advance(WATCH_INTERVAL); await h.answer(riding("second")); }
  assert.deepEqual(h.docked, [{ tripId: "first", latest: null }]);
  await h.advance(WATCH_INTERVAL);
  await h.answer(over("second"));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["first", "second"]);
});

test("one empty list never ends a ride: the history has to show it", async () => {
  const h = harness();
  const old = trip("old", "2026-10-29T10:00:00Z");
  h.watch.follow("ride", 20449);
  await h.advance(0);
  await h.answer(none(old));
  assert.equal(h.docked.length, 0);
  await h.advance(WATCH_INTERVAL);
  await h.answer(riding("ride"));
  assert.deepEqual(h.listed.at(-1), ["ride"]);
  for (let turn = 0; turn < HISTORY_LAG / WATCH_INTERVAL; turn++) { await h.advance(WATCH_INTERVAL); await h.answer(riding("ride")); }
  await h.advance(WATCH_INTERVAL);
  await h.answer(none(old));
  assert.equal(h.docked.length, 0, "missing for the first time, whatever was missing before");
  await h.advance(WATCH_INTERVAL);
  const finished = trip("ride", "2026-10-29T12:03:00Z");
  await h.answer(none(finished));
  assert.deepEqual(h.docked, [{ tripId: "ride", latest: finished }]);
});

test("a ride the history never shows is over two minutes after it left the list", async () => {
  const h = harness();
  h.watch.follow("ride");
  await h.advance(WATCH_INTERVAL);
  await h.answer(none());
  for (let elapsed = WATCH_INTERVAL; elapsed < HISTORY_LAG; elapsed += WATCH_INTERVAL) { await h.advance(WATCH_INTERVAL); await h.answer(none()); }
  assert.equal(h.docked.length, 0);
  await h.advance(WATCH_INTERVAL);
  await h.answer(none());
  assert.deepEqual(h.docked, [{ tripId: "ride", latest: null }]);
  assert.equal(h.watch.active, false);
});

test("the same bike unlocked again is followed, even when the answer still names the ride before", async () => {
  const h = harness();
  h.watch.follow("first");
  await h.advance(WATCH_INTERVAL);
  await h.answer(riding("first"));
  h.watch.follow("first", 20449);
  await h.advance(0);
  await h.answer(over("first"));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["first"]);
  h.watch.follow("first", 20449);
  await h.advance(0);
  await h.answer(over("first"));
  assert.equal(h.watch.active, true, "the second unlock is still waited for");
  await h.advance(WATCH_INTERVAL);
  await h.answer(riding("second"));
  assert.deepEqual(h.listed.at(-1), ["second"]);
  await h.advance(WATCH_INTERVAL);
  await h.answer(over("second"));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["first", "second"]);
});

test("a ride made with the page hidden does not use up the next unlock of the same bike", async () => {
  const h = harness();
  h.watch.follow(null, 20449);
  await h.setVisible(false);
  await h.advance(10 * 60_000);
  await h.setVisible(true);
  await h.answer(new Error("offline"));
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  await h.answer(none(trip("first", "2026-10-29T12:08:00Z", { startedAt: "2026-10-29T12:00:10Z" })));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["first"]);
  await h.advance(WATCH_INTERVAL);
  await h.answer(riding("second"));
  assert.deepEqual(h.listed.at(-1), ["second"]);
  assert.equal(h.watch.active, true);
});

test("a ride still listed is not over, and the ride of another bike is not this unlock", async () => {
  const h = harness();
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  const ride = trip("ride", "2026-10-29T12:00:15Z", { startedAt: "2026-10-29T12:00:05Z" });
  await h.answer({ ongoing: [ride], latest: ride });
  assert.deepEqual(h.docked, []);
  const other = harness();
  other.watch.follow(null, 20449);
  await other.advance(WATCH_INTERVAL);
  await other.answer(none({ ...ride, bikeNumber: 11111 }));
  assert.deepEqual(other.docked, []);
});

test("each ride has its own sheet, one after the other, and none comes back once closed", () => {
  const companion = readFileSync("components/companion.tsx", "utf8");
  assert.match(companion, /const announce = useCallback\(\(trip: Trip\) => \{ if \(countedTrips\(\[trip\]\)\.length && !wasDismissed\(browserStorage\(\), trip\.id\)\) setEnded\(\(trips\) => trips\.some\(\(item\) => item\.id === trip\.id\) \? trips : \[\.\.\.trips, trip\]\); \}, \[\]\);/);
  assert.match(companion, /<TripEndedSheet key=\{ended\[0\]\.id\} trip=\{ended\[0\]\} onClose=\{\(\) => setEnded\(\(trips\) => trips\.filter\(\(item\) => item\.id !== ended\[0\]\.id\)\)\}\/>/, "the stars of a ride never move to the next one");
  assert.match(companion, /data\?\.trips\?\.find\(\(item\) => item\.id === tripId\) \?\? \(latest\?\.id === tripId \? latest : null\)/, "only the ride that ended is announced");
  assert.match(companion, /unlocked: \(tripId: string \| null, bikeNumber: number, sentAt\?: number\) => watch\.current\?\.follow\(tripId, bikeNumber, sentAt\)/);
  assert.match(companion, /if \(state\.kind === "signedOut"\) \{ watch\.current\?\.stop\(\); lateEnds\.current\.clear\(\); return; \}/);
  assert.match(companion, /document\.addEventListener\("visibilitychange", changed\);/);
  assert.match(companion, /for \(const trip of state\.data\.ongoing \?\? \[\]\) if \(!dockedTrips\.current\.has\(trip\.id\)\) watch\.current\?\.follow\(trip\.id\);/, "every ride is followed, not the first one only");
  assert.match(companion, /visible: \(\) => document\.visibilityState === "visible"/);
  const actions = readFileSync("components/bike-actions.tsx", "utf8");
  assert.match(actions, /else \{\n\s+account\?\.unlocked\(tripId, place\.bikeNumber, sentAt \?\? undefined\);/);
  assert.match(actions, /if \(action === "unlock" && isUncertain\(outcome\)\) account\?\.unlocked\(null, place\.bikeNumber, sentAt\);/);
  const velov = /export async function getTripCheck[\s\S]*?\n\}/.exec(readFileSync("lib/velov.ts", "utf8"))![0];
  assert.match(velov, /if \(error instanceof VelovError && error\.code === "expired"\) throw error; return null;/);
  assert.match(velov, /if \(!history\) return \{ ongoing: riding\.length \? riding : null, latest: null \};/);
});

test("a reading sent before the ride was found never ends it", async () => {
  const h = harness();
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  h.watch.follow("fresh", 20449);
  await h.advance(1_000);
  await h.answer(none());
  assert.deepEqual(h.docked, []);
  assert.deepEqual(h.listed, []);
  await h.advance(0);
  await h.answer(riding("fresh"));
  assert.deepEqual(h.listed, [["fresh"]]);
});

test("a new unlock is read after 20 seconds, whatever failed before it", async () => {
  const h = harness();
  h.watch.follow(null, 20449);
  for (const wait of [1, 2]) { await h.advance(wait * WATCH_INTERVAL); await h.answer(new Error("offline")); }
  await h.advance(5_000);
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  assert.equal(h.checks, 3);
});

test("a ride is announced once, and never taken for the next unlock of the same bike", async () => {
  const h = harness();
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  const ridden = trip("ridden", "2026-10-29T12:00:15Z", { startedAt: "2026-10-29T12:00:05Z", bikeNumber: 20449 });
  await h.answer(none(ridden));
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  await h.answer(none(ridden));
  assert.equal(h.docked.length, 1);
  assert.equal(h.watch.active, true, "the second unlock is still waited for");
  await h.advance(WATCH_INTERVAL);
  await h.answer({ ongoing: [trip("ridden", null, { bikeNumber: 20449 })], latest: null });
  assert.equal(h.watch.active, true, "even if the first ride is listed again for a moment");
  await h.advance(WATCH_INTERVAL);
  await h.answer({ ongoing: [trip("again", null, { bikeNumber: 20449 })], latest: null });
  await h.advance(WATCH_INTERVAL);
  await h.answer(none(trip("again", "2026-10-29T12:01:15Z", { bikeNumber: 20449 })));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["ridden", "again"]);
  h.watch.follow(null, 20117);
  while (h.watch.active) { await h.advance(WATCH_INTERVAL); if (h.inFlight) await h.answer(none()); }
  assert.equal(h.docked.length, 2, "nor two minutes after it was listed again");
});

test("the two minutes start at the answer, and the ride may start a little before the unlock on Vélo’v’s clock", async () => {
  const h = harness();
  h.watch.follow(null, 20449, now - 70_000);
  for (let elapsed = WATCH_INTERVAL; elapsed < UNLOCK_GRACE; elapsed += WATCH_INTERVAL) { await h.advance(WATCH_INTERVAL); await h.answer(none()); }
  assert.equal(h.watch.active, true);
  await h.advance(WATCH_INTERVAL);
  await h.answer(none(trip("early", "2026-10-29T12:01:00Z", { startedAt: "2026-10-29T11:56:00Z" })));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["early"]);
});

test("an older ride of another bike does not answer for the bike unlocked last", async () => {
  const h = harness();
  await h.setVisible(false);
  h.watch.follow(null, 11111);
  await h.advance(30 * 60_000);
  h.watch.follow(null, 20449);
  await h.setVisible(true);
  await h.advance(WATCH_INTERVAL);
  await h.answer(none(trip("old", "2026-10-29T12:10:00Z", { startedAt: "2026-10-29T12:01:00Z", bikeNumber: 20449 })));
  assert.deepEqual(h.docked, []);
});

test("the ride that ended just before an unlock of the same bike is not announced as this one", async () => {
  const h = harness();
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  await h.answer(none(trip("before", "2026-10-29T11:59:00Z", { startedAt: "2026-10-29T11:57:00Z", bikeNumber: 20449 })));
  assert.deepEqual(h.docked, []);
  assert.equal(h.watch.active, true);
});

test("a ride that starts and docks while the page is hidden still ends with « Trajet terminé »", async () => {
  const h = harness();
  await h.setVisible(false);
  h.watch.follow(null, 20449);
  await h.advance(10 * 60_000);
  assert.equal(h.checks, 0);
  await h.setVisible(true);
  const ridden = trip("ridden", "2026-10-29T12:08:00Z", { startedAt: "2026-10-29T12:01:00Z", bikeNumber: 20449 });
  await h.answer(none(ridden));
  assert.deepEqual(h.docked, [{ tripId: "ridden", latest: ridden }]);
  assert.equal(h.watch.active, false);
  const other = harness();
  other.watch.follow(null, 20449);
  while (other.watch.active) {
    await other.advance(WATCH_INTERVAL);
    if (other.inFlight) await other.answer(none(trip("old", "2026-10-29T11:00:00Z", { startedAt: "2026-10-29T10:30:00Z", bikeNumber: 20449 })));
  }
  assert.deepEqual(other.docked, [], "an older trip of the same bike is not this unlock");
});

test("an unlock that never turns into a trip stops the watch after the grace period", async () => {
  const h = harness();
  h.watch.follow(null);
  while (h.watch.active) {
    await h.advance(WATCH_INTERVAL);
    if (h.inFlight) await h.answer(none());
  }
  assert.equal(h.docked.length, 0);
  assert.equal(h.checks, UNLOCK_GRACE / WATCH_INTERVAL);
});

test("a bike unlocked again is followed for as long as the first time", async () => {
  const h = harness();
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  await h.answer(none());
  await h.advance(WATCH_INTERVAL);
  await h.answer(none());
  await h.advance(35_000);
  if (h.inFlight) await h.answer(none());
  h.watch.follow(null, 20449);
  for (let turn = 0; turn < 3; turn++) { await h.advance(WATCH_INTERVAL); await h.answer(none()); }
  assert.equal(h.watch.active, true, "two minutes after the first unlock, the second one is still followed");
  await h.advance(WATCH_INTERVAL);
  await h.answer(riding("again"));
  assert.deepEqual(h.listed.at(-1), ["again"]);
  while (h.watch.active) { await h.advance(WATCH_INTERVAL); if (h.inFlight) await h.answer(none()); }
  assert.equal(h.docked.length, 1);
});

test("the bike unlocked last is the one whose ride is announced", async () => {
  const h = harness();
  h.watch.follow(null, 20449);
  await h.advance(10_000);
  h.watch.follow(null, 20117);
  await h.setVisible(false);
  await h.advance(10 * 60_000);
  await h.setVisible(true);
  const ridden = trip("ridden", "2026-10-29T12:08:00Z", { startedAt: "2026-10-29T12:01:00Z", bikeNumber: 20117 });
  await h.answer(none(ridden));
  assert.deepEqual(h.docked, [{ tripId: "ridden", latest: ridden }]);
});

test("a ride found over by a late check still counts from the first unlock", async () => {
  const h = harness();
  h.watch.follow(null, 20449);
  await h.setVisible(false);
  await h.advance(20 * 60_000);
  h.watch.follow(null, 20449);
  await h.setVisible(true);
  const ridden = trip("ridden", "2026-10-29T12:08:00Z", { startedAt: "2026-10-29T12:01:00Z", bikeNumber: 20449 });
  if (!h.inFlight) await h.advance(WATCH_INTERVAL);
  await h.answer(none(ridden));
  assert.deepEqual(h.docked, [{ tripId: "ridden", latest: ridden }]);
});

test("an answer read long after the unlock still finds the ride made meanwhile", async () => {
  const h = harness();
  await h.advance(15 * 60_000);
  h.watch.follow(null, 20449, now);
  await h.advance(WATCH_INTERVAL);
  const ridden = trip("ridden", "2026-10-29T12:08:00Z", { startedAt: "2026-10-29T12:01:00Z", bikeNumber: 20449 });
  await h.answer(none(ridden));
  assert.deepEqual(h.docked, [{ tripId: "ridden", latest: ridden }]);
});

test("stopping drops the answer of a check already sent, even once a new ride is followed", async () => {
  const h = harness();
  h.watch.follow("ride");
  await h.advance(WATCH_INTERVAL);
  h.watch.stop();
  assert.equal(h.timers.length, 0);
  h.watch.follow("next");
  await h.answer(none());
  assert.equal(h.docked.length, 0);
  assert.equal(h.watch.active, true);
});

test("following the same ride again does not push its next check back", async () => {
  const h = harness();
  h.watch.follow("ride");
  await h.advance(WATCH_INTERVAL - 5_000);
  h.watch.follow("ride");
  await h.advance(5_000);
  assert.equal(h.checks, 1);
});

test("F5: coming back to the page waits for what is left of the delay since the last check", async () => {
  const h = harness();
  h.watch.follow("ride");
  await h.advance(5_000);
  await h.setVisible(false);
  await h.setVisible(true);
  await h.setVisible(false);
  await h.advance(5_000);
  await h.setVisible(true);
  assert.equal(h.checks, 0);
  assert.equal(h.timers.length, 1);
  await h.advance(WATCH_INTERVAL - 10_000 - 1);
  assert.equal(h.checks, 0);
  await h.advance(1);
  assert.equal(h.checks, 1);
  await h.answer(riding("ride"));
  await h.setVisible(false);
  await h.advance(3_000);
  await h.setVisible(true);
  await h.advance(WATCH_INTERVAL - 3_000 - 1);
  assert.equal(h.checks, 1);
  await h.advance(1);
  assert.equal(h.checks, 2);
});

test("F5: an unavailable or refused check doubles the delay up to 2 minutes, a good answer restores it", async () => {
  const h = harness();
  h.watch.follow("ride");
  await h.advance(WATCH_INTERVAL);
  const gaps: number[] = [];
  for (const failure of [new Error("HTTP 429"), { ongoing: null, latest: null }, new Error("HTTP 503"), new Error("HTTP 429")]) {
    await h.answer(failure);
    const sent = h.checks;
    let waited = 0;
    while (h.checks === sent) { await h.advance(1_000); waited += 1_000; }
    gaps.push(waited);
  }
  assert.deepEqual(gaps, [2 * WATCH_INTERVAL, 4 * WATCH_INTERVAL, WATCH_BACKOFF_CAP, WATCH_BACKOFF_CAP]);
  await h.answer(riding("ride"));
  await h.advance(WATCH_INTERVAL);
  assert.equal(h.inFlight, 1);
});

test("F7: stopping and following again during a slow check still leaves exactly one timer for the new ride", async () => {
  const h = harness();
  h.watch.follow("ride");
  await h.advance(WATCH_INTERVAL);
  h.watch.stop();
  h.watch.follow("next");
  assert.equal(h.timers.length, 0);
  await h.answer(none());
  assert.equal(h.docked.length, 0);
  assert.equal(h.timers.length, 1);
  await h.advance(WATCH_INTERVAL);
  assert.equal(h.checks, 2);
  await h.answer(over("next"));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["next"]);
});

test("R1: a rating is sent once per trip, even when the sheet is reopened during the send or after an uncertain answer", async () => {
  let clock = now;
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  const tab = createOperations(() => storage, () => clock);
  const answers: ((response: Response) => void)[] = [];
  const posts: string[] = [];
  const send = ((url: string) => { posts.push(url); return new Promise<Response>((resolve) => answers.push(resolve)); }) as unknown as typeof fetch;
  const rate = () => runOnce(tab, "rate:trip-1", () => sendStars("trip-1", 20449, 5, "a".repeat(64), send), { keep: true, meta: { stars: 5 } });
  const first = rate();
  assert.equal(await rate(), "busy", "sheet reopened while sending");
  answers.shift()!(Response.json(null, { status: 504 }));
  const outcome = await first;
  assert.ok(typeof outcome !== "string" && isUncertain(outcome));
  clock += SENDING_LIMIT + 2 * 60_000 + 3_600_000;
  const held = createOperations(() => storage, () => clock).get("rate:trip-1");
  assert.equal(held?.status, "uncertain", "Plus tard then reopening still asks for Vérifier");
  assert.equal(held?.meta.stars, 5);
  assert.equal(await rate(), "busy");
  assert.equal(posts.length, 1);
  assert.deepEqual(await settleHeld(createOperations(() => storage, () => clock), "rate:trip-1", async () => "applied", () => clock), { kind: "done" });

  const sheet = readFileSync(new URL("../components/trip-sheet.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(sheet, /inFlight/);
  assert.match(sheet, /const operation = useOperation\(rateKey\);/);
  assert.match(sheet, /runOnce\(operations, rateKey, \(\) => sendStars\(trip\.id, bikeNumber, picked, digest\), \{ keep: true, meta: \{ stars: picked \} \}\)/);
  assert.match(sheet, /\{operation \? <>[^\n]*>Vérifier<\/Button><\/> : <>[\s\S]*?Envoyer<\/Button>\n\s+<\/>\}/);
  assert.equal(sheet.match(/>Envoyer<\/Button>/g)?.length, 1);
  assert.match(sheet, /<Modal titleId="trip-detail-title" onClose=\{sending \? \(\) => \{\} : onClose\}>/);
  assert.match(sheet, /aria-label="Fermer" disabled=\{sending\} onClick=\{onClose\}/);
  assert.match(sheet, /<Modal titleId="trip-ended-title" onClose=\{sending \? \(\) => \{\} : close\}>/);
  assert.match(sheet, /aria-label="Fermer" disabled=\{sending\} onClick=\{close\}/);
});

test("R2: a rating the browser gave up on stays held while Vélo’v may still record it, and the browser waits past the 30 s route", async (t) => {
  const route = Number(/export const maxDuration = (\d+);/.exec(readFileSync(new URL("../app/api/trips/[id]/rate/route.ts", import.meta.url), "utf8"))![1]) * 1000;
  const waits: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms: number) => { waits.push(ms); return timeout(ms); });
  const lost = [async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); }, async () => Response.json(null, { status: 502 })];
  for (const answer of lost) {
    let clock = now;
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    const tab = createOperations(() => storage, () => clock);
    const posts: string[] = [];
    const send = (async (url: string) => { posts.push(url); return answer(); }) as unknown as typeof fetch;
    const rate = () => runOnce(tab, "rate:trip-1", () => sendStars("trip-1", 20449, 4, "a".repeat(64), send), { keep: true, meta: { stars: 4 } });
    const outcome = await rate();
    assert.ok(typeof outcome !== "string" && isUncertain(outcome));
    const notYetRated = async () => "unchanged" as const;
    clock += 1_000;
    assert.equal((await settleHeld(tab, "rate:trip-1", notYetRated, () => clock))?.kind, "uncertain", "the history may not show the rating yet");
    assert.equal(tab.get("rate:trip-1")?.status, "uncertain");
    assert.equal(await rate(), "busy", "no Vous pouvez réessayer while the first POST may still land");
    clock += HISTORY_LAG;
    assert.equal((await settleHeld(tab, "rate:trip-1", notYetRated, () => clock))?.kind, "refused");
    assert.equal(tab.get("rate:trip-1"), null);
    assert.equal(posts.length, 1);
  }
  assert.ok(waits.length === 2 && waits.every((ms) => ms > route), `${waits} ms against a ${route} ms route`);
});

test("a ride that ended before the history could show it is announced by the first reading that does", () => {
  const ends = createLateEnds();
  ends.wait("late");
  assert.deepEqual(ends.shown(null), []);
  assert.deepEqual(ends.shown([trip("other", "2026-10-29T11:00:00Z")]), []);
  const late = trip("late", "2026-10-29T12:00:00Z");
  assert.deepEqual(ends.shown([late, trip("other", "2026-10-29T11:00:00Z")]), [late]);
  assert.deepEqual(ends.shown([late]), [], "announced once");
  ends.wait("lost");
  ends.clear();
  assert.deepEqual(ends.shown([trip("lost", "2026-10-29T12:00:00Z")]), [], "nothing is kept for the next account");
  const companion = readFileSync("components/companion.tsx", "utf8");
  assert.match(companion, /else if \(stamp\.live\(\)\) lateEnds\.current\.wait\(tripId\);/);
  assert.match(companion, /for \(const late of lateEnds\.current\.shown\(state\.data\.trips\)\) \{ forgetStats\(\); announce\(late\); \}/);
});

test("signing in again offers the last ride to rate, as a page load does", () => {
  const companion = readFileSync("components/companion.tsx", "utf8");
  const connected = /function connected\(\) \{[\s\S]*?\n  \}/.exec(companion)?.[0] ?? "";
  assert.match(connected, /greeted\.current = false;/);
  assert.ok(connected.indexOf("greeted.current = false;") < connected.indexOf("loadDashboard()"));
});

test("the « Trajet terminé » greeting waits for a readable trip list instead of being spent on a failed read", () => {
  const storage = memoryStorage();
  const finished = trip("latest", "2026-10-29T11:40:00Z");
  assert.deepEqual(greetingOf({ trips: null, ongoing: [] }, storage, now), { done: false, trip: null });
  assert.deepEqual(greetingOf({ trips: [finished], ongoing: null }, storage, now), { done: false, trip: null });
  assert.deepEqual(greetingOf({ trips: [finished], ongoing: [trip("ride", null, { status: "STARTED" })] }, storage, now), { done: true, trip: null });
  assert.deepEqual(greetingOf({ trips: [finished], ongoing: [] }, storage, now), { done: true, trip: finished });
  assert.match(readFileSync("components/companion.tsx", "utf8"), /const greeting = greetingOf\(state\.data, browserStorage\(\)\);\n    greeted\.current = greeting\.done;/);
});

test("a second ride that ended while the page slept and the first went on still gets its sheet, once", async () => {
  const h = harness();
  const first = trip("first", null, { bikeNumber: 111, status: "STARTED", startedAt: "2026-10-29T11:50:00Z" });
  h.watch.follow("first");
  h.watch.follow(null, 20449);
  await h.advance(5_000);
  await h.setVisible(false);
  await h.advance(12 * 60_000);
  await h.setVisible(true);
  await h.answer({ ongoing: [first], latest: null });
  await h.advance(WATCH_INTERVAL);
  await h.answer({ ongoing: [first], latest: null });
  assert.equal(h.docked.length, 0, "the history is not read while a ride goes on");
  const second = trip("second", "2026-10-29T12:10:00Z", { startedAt: "2026-10-29T12:00:30Z" });
  const cancelled = trip("cancelled", "2026-10-29T12:01:00Z", { startedAt: "2026-10-29T12:00:20Z", status: "ERROR" });
  const older = trip("older", "2026-10-29T11:40:00Z", { startedAt: "2026-10-29T11:30:00Z" });
  const ended = { ...first, status: "FINISHED", endedAt: "2026-10-29T12:12:30Z" };
  await h.advance(WATCH_INTERVAL);
  await h.answer({ ongoing: [], latest: ended, recent: [ended, second, cancelled, older] });
  assert.deepEqual(h.docked.map((item) => item.tripId).sort(), ["first", "second"]);
  assert.equal(h.watch.active, false);
});

test("a ride the history still hides when the page wakes up gets its sheet as soon as it shows", async () => {
  for (const late of [20_000, 60_000, 100_000]) {
    const h = harness();
    h.watch.follow(null, 20449);
    await h.advance(5_000);
    await h.setVisible(false);
    await h.advance(15 * 60_000);
    await h.setVisible(true);
    const done = trip("slept", "2026-10-29T12:14:00Z", { startedAt: "2026-10-29T12:00:30Z" });
    await h.answer({ ongoing: [], latest: null, recent: [] });
    for (let at = WATCH_INTERVAL; at <= 3 * 60_000; at += WATCH_INTERVAL) {
      await h.advance(WATCH_INTERVAL);
      if (h.inFlight) await h.answer(at >= late ? { ongoing: [], latest: done, recent: [done] } : { ongoing: [], latest: null, recent: [] });
    }
    assert.deepEqual(h.docked.map((item) => [item.tripId, item.latest?.id]), [["slept", "slept"]], String(late));
    assert.equal(h.watch.active, false, "the watch stops once the history has had its two minutes");
    assert.ok(h.checks <= 8);
  }
});

test("two bikes unlocked before the first ride is listed each get their sheet", async () => {
  const h = harness();
  h.watch.follow(null, 111);
  await h.advance(15_000);
  h.watch.follow(null, 20449);
  await h.advance(5_000);
  await h.setVisible(false);
  await h.advance(14 * 60_000);
  await h.setVisible(true);
  const first = trip("first", "2026-10-29T12:12:00Z", { bikeNumber: 111, startedAt: "2026-10-29T12:00:10Z" });
  const second = trip("second", "2026-10-29T12:13:00Z", { startedAt: "2026-10-29T12:00:40Z" });
  await h.answer({ ongoing: [], latest: second, recent: [second, first] });
  assert.deepEqual(h.docked.map((item) => item.tripId).sort(), ["first", "second"]);
});

test("an unlock no history answered yet is remembered beside a newer one", async () => {
  const h = harness();
  h.watch.follow("long");
  h.watch.follow(null, 111);
  for (let at = 0; at < 3 * 60_000; at += WATCH_INTERVAL) { await h.advance(WATCH_INTERVAL); await h.answer(riding("long")); }
  h.watch.follow(null, 20449);
  await h.advance(WATCH_INTERVAL);
  const hidden = trip("hidden", "2026-10-29T12:02:00Z", { bikeNumber: 111, startedAt: "2026-10-29T12:00:10Z" });
  await h.answer({ ...riding("long"), recent: [hidden] });
  assert.deepEqual(h.docked.map((item) => item.tripId), ["hidden"]);
});

test("two rides that ended while the page slept each get their sheet from the first answer, with their own trip", async () => {
  const h = harness();
  h.watch.follow("first");
  h.watch.follow(null, 20449);
  await h.advance(5_000);
  await h.setVisible(false);
  await h.advance(12 * 60_000);
  await h.setVisible(true);
  const second = trip("second", "2026-10-29T12:08:00Z", { startedAt: "2026-10-29T12:00:30Z" });
  const first = trip("first", "2026-10-29T12:10:00Z", { bikeNumber: 111, startedAt: "2026-10-29T11:50:00Z" });
  await h.answer({ ongoing: [], latest: first, recent: [first, second] });
  assert.deepEqual(h.docked.map((item) => [item.tripId, item.latest?.id]).sort(), [["first", "first"], ["second", "second"]]);
});

test("a watch that rested sees the end of its ride when the account is read again, even if nothing is ongoing any more", async () => {
  const h = harness();
  h.watch.follow("ride");
  while (h.watch.active) { await h.advance(WATCH_INTERVAL); if (h.inFlight) await h.answer(riding("ride")); }
  const sent = h.checks;
  h.watch.accountRead();
  await h.advance(0);
  assert.equal(h.checks, sent + 1);
  await h.answer(over("ride"));
  assert.deepEqual(h.docked.map((item) => item.tripId), ["ride"]);
  h.watch.accountRead();
  await h.advance(WATCH_INTERVAL);
  assert.equal(h.checks, sent + 1, "nothing left to follow, nothing sent");
  assert.match(readFileSync("components/companion.tsx", "utf8"), /watch\.current\?\.accountRead\(\);/);
});
