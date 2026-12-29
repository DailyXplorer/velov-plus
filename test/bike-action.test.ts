import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { pollUnlock, readBookingCheck, sendBikeAction, unlockCheck, warnsOfDistance } from "../lib/bike-action.ts";
import type { Booking, Trip } from "../lib/models.ts";
import type { TripCheck } from "../lib/trip-end.ts";
import { ACCOUNT_HEADER, ACTION_TIMEOUT, accountDigest } from "../lib/operations.ts";
import { isUncertain } from "../lib/outcome.ts";

const realFetch = globalThis.fetch;
beforeEach(() => { globalThis.fetch = (() => { throw new Error("network call in a unit test"); }) as typeof fetch; });
afterEach(() => { globalThis.fetch = realFetch; });

const place = { stationNumber: 2002, standNumber: 12, bikeNumber: 20449 };

test("unlock and booking POSTs give up on their own before runOnce stops waiting and within the route limit", async (t) => {
  const waits: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms: number) => { waits.push(ms); return timeout(ms); });
  for (const [action, route] of [["unlock", "unlock"], ["book", "bookings"]] as const) {
    const limit = Number(/export const maxDuration = (\d+);/.exec(readFileSync(new URL(`../app/api/${route}/route.ts`, import.meta.url), "utf8"))![1]) * 1000;
    waits.length = 0;
    const calls: { url: string; init?: RequestInit }[] = [];
    const send = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); }) as unknown as typeof fetch;
    const outcome = await sendBikeAction(action, place, send);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `/api/${route}`);
    assert.ok(calls[0].init?.signal instanceof AbortSignal, action);
    assert.equal(waits.length, 1, action);
    assert.ok(waits[0] < ACTION_TIMEOUT, action);
    assert.ok(waits[0] <= limit, action);
    assert.ok(isUncertain(outcome), action);
  }
});

test("a bike action names the account the page shows, so the server can refuse it after an account switch elsewhere", async () => {
  const seen: Headers[] = [];
  const send = (async (_url: string, init?: RequestInit) => { seen.push(new Headers(init?.headers)); return Response.json({ ok: true, httpStatus: 200, transactionState: "OK", code: null, message: null, detail: null, ongoing: null }); }) as unknown as typeof fetch;
  await sendBikeAction("unlock", { ...place, account: "Person@Example.com " }, send);
  assert.equal(seen[0].get(ACCOUNT_HEADER), await accountDigest("person@example.com"));
  await sendBikeAction("book", { ...place, account: null }, send);
  assert.equal(seen[1].get(ACCOUNT_HEADER), null);
});

async function flush() { for (let index = 0; index < 5; index++) await Promise.resolve(); }
async function run(t: { mock: { timers: { tick: (ms: number) => void } } }, seconds = 200) {
  for (let second = 0; second < seconds; second++) { t.mock.timers.tick(1000); await flush(); }
}

test("an uncertain unlock is re-read on the iOS schedule, then once more two minutes after the send, reads only", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const at = Date.now();
  const checks: number[] = [];
  pollUnlock(async () => { checks.push((Date.now() - at) / 1000); return false; }, at);
  await run(t);
  assert.deepEqual(checks, [2, 5, 10, 15, 20, 30, 40, 50, 60, 70, 120]);
});

test("the unlock poll stops once the trip is found, and when the sheet closes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  let found = 0;
  pollUnlock(async () => ++found === 3, Date.now());
  await run(t);
  assert.equal(found, 3);
  let closed = 0;
  const stop = pollUnlock(async () => { closed++; return false; }, Date.now());
  await run(t, 6);
  stop();
  await run(t);
  assert.equal(closed, 2);
});

test("a restored uncertain unlock resumes the remaining checks, or checks once when they have all passed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const at = Date.now() - 45_000;
  const checks: number[] = [];
  pollUnlock(async () => { checks.push(Math.round((Date.now() - at) / 1000)); return false; }, at);
  await run(t);
  assert.deepEqual(checks, [50, 60, 70, 120]);
  let late = 0;
  pollUnlock(async () => { late++; return false; }, Date.now() - 10 * 60_000);
  await run(t);
  assert.equal(late, 1);
});

test("the bike sheet polls an uncertain unlock and lets the dock watch follow it", () => {
  const source = readFileSync(new URL("../components/bike-actions.tsx", import.meta.url), "utf8");
  assert.match(source, /pollUnlock\(/);
  assert.match(source, /isUncertain\(outcome\)\) account\?\.unlocked\(null, place\.bikeNumber, sentAt\)/);
  assert.match(source, /if \(outcome\.httpStatus === 401\) \{ setStep\(\{ kind: "sending", action \}\); await account\?\.recheck\(\); \}\n\s+if \(!stamp\.live\(\)\) return;/, "a 401 reads the account again, which signs out only if the session is really over");
  assert.match(source, /setFailure\(outcome\.code === "expired" \? \{ \.\.\.outcome, message: SESSION_RENEWED \} : outcome\);/);
  assert.match(readFileSync(new URL("../components/companion.tsx", import.meta.url), "utf8"), /recheck: loadDashboard \}\)/);
});

test("an unlock is proved by a ride of this bike cancelled afterwards, never by an error without an end", () => {
  const sentAt = Date.parse("2026-10-29T12:00:00Z");
  const ride = (status: string, endedAt: string | null, bikeNumber = 20449) => ({ id: "t-1", status, startedAt: "2026-10-29T12:00:10Z", endedAt, bikeNumber }) as Trip;
  const check = (trip: Trip) => unlockCheck({ ongoing: [], latest: null, recent: [trip] }, 20449, sentAt).check;
  assert.equal(check(ride("REVERSED", "2026-10-29T12:05:00Z")), "applied");
  assert.equal(check(ride("ERROR", "2026-10-29T12:05:00Z")), "applied");
  assert.equal(check(ride("ERROR", null)), "unknown");
  assert.equal(check(ride("ERROR", null, 111)), "unchanged");
});

test("a booking used before its fifteen minutes are over is never said to be unrecorded", async () => {
  const sentAt = Date.parse("2026-10-29T12:00:00Z");
  const now = () => sentAt + 5 * 60_000;
  const ride = { id: "t-1", status: "FINISHED", startedAt: "2026-10-29T12:01:00Z", endedAt: "2026-10-29T12:04:00Z", bikeNumber: 20449 } as Trip;
  const booking = { id: "b", bikeNumber: 20449 } as Booking;
  let reads = 0;
  const after = (trips: TripCheck, bookings: Booking[] = []) => readBookingCheck(20449, sentAt, async () => bookings, async () => { reads += 1; return trips; }, now);
  assert.equal(await after({ ongoing: [], latest: null }, [booking]), "applied");
  assert.equal(reads, 0, "a booking still listed needs no other reading");
  assert.equal(await after({ ongoing: [], latest: ride, recent: [ride] }), "lapsed");
  assert.equal(await after({ ongoing: [{ ...ride, endedAt: null }], latest: null }), "lapsed");
  assert.equal(await after({ ongoing: null, latest: null }), "unknown");
  assert.equal(await after({ ongoing: [], latest: { ...ride, bikeNumber: 111 }, recent: [{ ...ride, bikeNumber: 111 }] }), "unchanged");
});

test("the warning about distance shows past 200 metres, for an unlock only, and never without a position", () => {
  assert.deepEqual([201, 200, 0, null].map((distance) => warnsOfDistance("unlock", distance)), [true, false, false, false]);
  assert.equal(warnsOfDistance("book", 5_000), false);
  assert.match(readFileSync(new URL("../components/bike-actions.tsx", import.meta.url), "utf8"), /const far = warnsOfDistance\(action, distance\);[\s\S]*\{far \? <p className="bike-action-far" role="alert">/);
});
