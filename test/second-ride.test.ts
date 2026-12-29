import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import type { Outcome } from "../lib/models.ts";
import { sendBikeAction } from "../lib/bike-action.ts";
import { ACCOUNT_HEADER, ACTION_TIMEOUT } from "../lib/operations.ts";
import { isUncertain } from "../lib/outcome.ts";
import { sendInvitation, sendPromoCode } from "../lib/promo-client.ts";
import { deferPromoCode, readPromoCodes, removePromoCode, savePromoCode } from "../lib/promo-storage.ts";
import { type InvitationStatus, canConfirm, passFor, passNote, refusedInvitation } from "../lib/second-ride.ts";

const original = globalThis.fetch;
beforeEach(() => { globalThis.fetch = (() => { throw new Error("Real network forbidden"); }) as typeof fetch; });
afterEach(() => { globalThis.fetch = original; });

const done: Outcome = { ok: true, httpStatus: 200, transactionState: null, code: null, message: null, detail: null };
function recorder(status: number, body?: unknown, network = false) {
  const calls: { url: string; init: RequestInit }[] = [];
  const send = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    if (network) throw new TypeError("lost response");
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { calls, send };
}

const status: InvitationStatus = { riding: true, ready: false, ticket: false, cost: 50, balance: 120 };

const saved = [{ code: "INVITE-EXAMPLE", createdAt: "2026-12-28T09:00:00Z" }];

test("the offer follows the reserve first, then the points, and says what is missing", () => {
  assert.equal(passFor({ ...status, riding: false }, saved, false), null, "a first ride never spends an invitation");
  assert.deepEqual(passFor({ ...status, ready: true, ticket: true }, saved, false), { kind: "ready", ticket: true }, "a ticket already there comes before a code");
  assert.deepEqual(passFor(status, saved, true), { kind: "code", code: "INVITE-EXAMPLE" });
  assert.deepEqual(passFor(status, [], false), { kind: "points", cost: 50 });
  assert.deepEqual(passFor({ ...status, balance: 38 }, [], false), { kind: "short", missing: 12 });
  assert.deepEqual(passFor(status, [], true), { kind: "held" }, "an unconfirmed request is never paid twice");
  assert.deepEqual(passFor({ ...status, cost: null }, [], false), { kind: "closed" });
  assert.deepEqual(passFor(status, null, false), { kind: "closed" }, "an unreadable reserve never leads to a second payment");
  assert.deepEqual([{ kind: "ready", ticket: true }, { kind: "code", code: "A" }, { kind: "points", cost: 50 }, { kind: "short", missing: 1 }, { kind: "held" }, { kind: "closed" }].map((pass) => canConfirm(pass as never)), [true, true, true, false, false, false]);
});

test("the confirmation says in one sentence what the second bike uses", () => {
  assert.equal(passNote({ kind: "code", code: "A" }), "Vous avez déjà un trajet en cours\u00a0: ce vélo utilisera votre invitation.");
  assert.equal(passNote({ kind: "points", cost: 50 }), "Vous avez déjà un trajet en cours\u00a0: ce vélo utilisera une invitation à 50\u00a0points.");
  assert.equal(passNote({ kind: "ready", ticket: false }), "Vous avez déjà un trajet en cours\u00a0: ce vélo sera votre second trajet.");
});

test("a used code leaves the reserve, a refused one goes last", () => {
  const map = new Map<string, string>();
  const store = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); }, removeItem: (key: string) => { map.delete(key); } };
  for (const code of ["A", "B"]) savePromoCode(store, "codes", code);
  assert.deepEqual(deferPromoCode(store, "codes", "A").map((entry) => entry.code), ["B", "A"]);
  removePromoCode(store, "codes", "B");
  assert.deepEqual(readPromoCodes(store, "codes").map((entry) => entry.code), ["A"]);
});

test("the browser sends the account with each step and gives up before the shared store and the route do", async (t) => {
  const waits: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms: number) => { waits.push(ms); return timeout(ms); });
  const ticket = recorder(200, { ...done, converted: true });
  assert.equal((await sendInvitation("digest", "INVITE-EXAMPLE", ticket.send)).converted, true);
  assert.equal(ticket.calls[0].url, "/api/account/invitation");
  assert.deepEqual(JSON.parse(String(ticket.calls[0].init.body)), { code: "INVITE-EXAMPLE" });
  const code = recorder(200, { ...done, promoCode: "NEW" });
  assert.equal((await sendPromoCode("digest", 50, code.send)).promoCode, "NEW");
  assert.deepEqual(JSON.parse(String(code.calls[0].init.body)), { expectedCost: 50 });
  for (const call of [ticket.calls[0], code.calls[0]]) assert.equal(new Headers(call.init.headers).get(ACCOUNT_HEADER), "digest");
  const limit = Number(/export const maxDuration = (\d+);/.exec(readFileSync("app/api/account/invitation/route.ts", "utf8"))![1]) * 1000;
  assert.ok(waits[0] < ACTION_TIMEOUT && waits[0] <= limit);
  for (const send of [recorder(200, {}, true).send, recorder(200, "?").send]) {
    const unknown = await sendInvitation("digest", "INVITE-EXAMPLE", send);
    assert.deepEqual([unknown.ok, unknown.converted, isUncertain(unknown)], [false, false, true]);
  }
});

test("only a second bike asks the server for another plan", async () => {
  const place = { stationNumber: 2002, standNumber: 12, bikeNumber: 20449 };
  const reply = { ...done, transactionState: "OK", ongoing: null };
  for (const second of [true, false]) {
    const { calls, send } = recorder(200, reply);
    await sendBikeAction("unlock", { ...place, second }, send);
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), second ? { ...place, second: true } : place);
  }
});

test("after a refusal the screen says what the next try would use, and a pass that cannot be used sends nothing", () => {
  const actions = readFileSync("components/bike-actions.tsx", "utf8");
  assert.match(actions, /: pass && canConfirm\(pass\) && !second\.loading \? <p className="bike-action-note bike-action-warning">\{passNote\(pass\)\}<\/p> : null\}/, "the points or the invitation are announced next to the error too");
  assert.match(actions, /if \(invited && !canConfirm\(pass\)\) return;\n\s+if \(invited\) \{\n\s+const prepared = await second\.prepare\(pass\);/);
  assert.match(actions, /setFailure\(prepared\.failure\); void second\.load\(\);/, "the price and the invitations are read again");
});

test("a click on « Vérifier » that lands as the check settles never sends a new unlock", () => {
  const actions = readFileSync("components/bike-actions.tsx", "utf8");
  assert.match(actions, /useEffect\(\(\) => uncertainId \? \(\) => \{ settledAt\.current = Date\.now\(\); \} : undefined, \[uncertainId\]\);/);
  assert.match(actions, /async function send\(action: Action\) \{\n\s+if \(Date\.now\(\) - settledAt\.current < SETTLED_PAUSE\) return;/);
});

test("a session renewed while the invitation is read or used leaves a way to try again", () => {
  const ride = readFileSync("components/second-ride.ts", "utf8");
  assert.match(ride, /if \(live\(\) && error instanceof ApiError && error\.status === 401\) await recheck\(\);\n\s+if \(!live\(\)\) return;\n\s+setStatus\(null\);\n\s+setFailed\(true\);/);
  assert.match(ride, /if \(failure\?\.httpStatus === 401\) await recheck\(\);\n\s+if \(!live\(\)\) return stopped;/);
});

test("the unlock goes: invitation first, release only once it is ready, one bike release at most", () => {
  const bike = readFileSync("components/bike-actions.tsx", "utf8");
  const send = /async function send\(action: Action\) \{[\s\S]*?\n  \}/.exec(bike)![0];
  assert.match(send, /const prepared = await second\.prepare\(pass\);\n\s+if \(!stamp\.live\(\)\) return;\n\s+if \(!prepared\.ready\) \{[\s\S]*?return;\n\s+\}\n\s+\}\n\s+const sentAt = Date\.now\(\);/, "the 60 seconds start after the invitation");
  assert.equal(send.match(/sendBikeAction\(/g)?.length, 1);
  assert.ok(send.indexOf('if (action === "unlock" && second.failed) { void second.load(); return; }') < send.indexOf("sendBikeAction("), "an offer that could not be read is read again, never skipped");
  assert.match(bike, /onSpent: \(\) => account\?\.spent\(\)/);
});

test("a passing refusal of the account, the rights or the rate says nothing about the invitation", () => {
  const refused = (httpStatus: number) => refusedInvitation({ ok: false, httpStatus, transactionState: null, code: "upstream.refused", message: null, detail: null });
  for (const status of [401, 403, 429]) assert.equal(refused(status), null, String(status));
  assert.equal(refused(400), "other");
});
