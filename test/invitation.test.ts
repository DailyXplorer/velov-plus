import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { completeInvitation, mainPlan, postInvitation, quoteInvitation, secondRide } from "../lib/invitation.ts";
import type { Outcome } from "../lib/models.ts";
import { isUncertain, refusesBike } from "../lib/outcome.ts";
import { invitationBodySchema } from "../lib/second-ride.ts";

const original = globalThis.fetch;
beforeEach(() => { globalThis.fetch = (() => { throw new Error("Real network forbidden"); }) as typeof fetch; });
afterEach(() => { globalThis.fetch = original; });

const auth = { accountId: "account/test", token: "app-token", identity: "user-token", code: "INVITE-EXAMPLE" };
const now = Date.parse("2026-12-28T09:30:00Z");
function recorder(status: number, body?: unknown, network = false) {
  const calls: { url: string; init: RequestInit }[] = [];
  const send = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    if (network) throw new TypeError("lost response");
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { calls, send };
}

const plan = (id: string, offerId: number, more: object = {}) => ({ id, isLocked: false, periods: [{ offerId }], ...more });
const yearly = plan("yearly", 1101252);
const invitation = plan("invitation", 579060);
const single = plan("single", 75171);

test("the quote sends the code to the invitation offer and lets only a zero price through", async () => {
  const { calls, send } = recorder(200, { offerId: 579060, initialPrice: 100, finalPrice: 0 });
  assert.equal(await quoteInvitation(auth, send, now), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.cyclocity.fr/contracts/lyon/offers/579060/supplements/badges/22/packages");
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.promocode, "INVITE-EXAMPLE");
  assert.equal(body.subscriptionStart, "2026-12-28T10:30:00", "the start is the time in Lyon, whatever the server's time zone");
  for (const price of [{ offerId: 579060, finalPrice: 100 }, { offerId: 75171, finalPrice: 0 }]) {
    const refused = await quoteInvitation(auth, recorder(200, price).send, now);
    assert.equal(refused?.code, "local.invitation.price");
    assert.match(refused!.message!, /Rien n’a été payé/);
    assert.equal(isUncertain(refused!), false);
  }
});

test("a code the quote refuses is a clear refusal, a quote that fails is not a verdict on the code", async () => {
  const refused = await quoteInvitation(auth, recorder(400, { code: "promocodes.exception.invalid", message: "Unknown" }).send, now);
  assert.equal(refused?.code, "local.invitation.code");
  assert.equal(refusesBike(refused!), false, "another bike would not help");
  for (const [status, body] of [[500, {}], [200, {}], [200, { offerId: 579060 }], [404, {}], [401, { code: "account.unauthorized" }], [403, { code: "role.not.allowed" }], [429, { code: "too.many" }]] as const) await assert.rejects(quoteInvitation(auth, recorder(status, body).send, now), String(status));
});

test("the conversion is one process on the account, with the typed values of the app", async () => {
  const { calls, send } = recorder(200, { executionId: 1, type: "SHORT_TERM_SUBSCRIPTION_V2", inError: false, toResume: false });
  const outcome = await postInvitation(auth, send, now);
  assert.equal(outcome.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.cyclocity.fr/contracts/lyon/accounts/account%2Ftest/processes");
  assert.equal(new Headers(calls[0].init.headers).get("content-type"), "application/vnd.processes.v2+json");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    type: "SHORT_TERM_SUBSCRIPTION_V2",
    parameters: {
      platform: "MOBILE", badgeType: "EXTERNAL", badgeId: "<[Format : java.lang.Long]>22", offerId: "<[Format : java.lang.Long]>579060",
      startDate: `<[Format : java.util.Date]>${now}`, promocode: "INVITE-EXAMPLE",
      browserJavaEnabled: true, browserTimeZone: -60, browserColorDepth: 32, browserScreenWidth: 390, browserScreenHeight: 844
    }
  });
});

test("a 200 converts only when its body proves it, and no failure is ever sent again", async () => {
  for (const [body, code, uncertain] of [
    [{ inError: true, error: { message: "promocode not valid" } }, "local.invitation.refused", false],
    [{ inError: false, toResume: true }, "local.invitation.resume", false],
    [{ executionId: 1 }, "local.unconfirmed", true]
  ] as const) {
    const { calls, send } = recorder(200, body);
    const outcome = await postInvitation(auth, send, now);
    assert.equal(calls.length, 1);
    assert.deepEqual([outcome.ok, outcome.code, isUncertain(outcome)], [false, code, uncertain]);
  }
  for (const lost of [recorder(200, {}, true), recorder(503, {})]) {
    const outcome = await postInvitation(auth, lost.send, now);
    assert.equal(lost.calls.length, 1);
    assert.equal(isUncertain(outcome), true);
    assert.match(outcome.message!, /Votre invitation a peut-\u2060être été utilisée/);
  }
});

const done: Outcome = { ok: true, httpStatus: 200, transactionState: null, code: null, message: null, detail: null };
const lost: Outcome = { ok: false, httpStatus: 0, transactionState: null, code: "network", message: "Vélo’v ne répond pas.", detail: null };
const refusedByProcess: Outcome = { ok: false, httpStatus: 0, transactionState: null, code: "local.invitation.refused", message: "Refusé", detail: null };

test("the ticket on the account is the proof: a lost answer is re-read, a success without a ticket stays uncertain", async () => {
  let posts = 0, reads = 0;
  const post = (outcome: Outcome) => async () => { posts += 1; return outcome; };
  const listedAt = (wanted: number) => async () => { reads += 1; if (reads === 1 && wanted > 1) throw new Error("offline"); return reads >= wanted; };
  const wait = async () => {};
  assert.deepEqual(await completeInvitation(post(lost), listedAt(3), wait), { ...lost, ok: true, code: null, message: null, converted: true });
  assert.deepEqual([posts, reads], [1, 3]);
  reads = 0;
  const silent = await completeInvitation(post(done), async () => { reads += 1; return false; }, wait);
  assert.deepEqual([silent.ok, silent.converted, isUncertain(silent), reads], [false, false, true, 4]);
  reads = 0;
  const refused = await completeInvitation(post(refusedByProcess), async () => { reads += 1; return false; }, wait);
  assert.deepEqual([refused.code, refused.converted, isUncertain(refused), reads], ["local.invitation.refused", false, false, 1]);
  assert.equal(posts, 3);
});

test("the second bike never uses the plan already on the road, nor a ticket already spent", () => {
  const riding = [{ subscriptionId: "yearly" }];
  const seen = (input: Partial<Parameters<typeof secondRide>[0]>) => secondRide({ current: [yearly], future: [], ongoing: riding, finished: [], ...input });
  assert.deepEqual(seen({}), { subscriptionId: null, pending: false, ready: false, ticket: false });
  assert.deepEqual(seen({ current: [invitation, yearly] }), { subscriptionId: "invitation", pending: false, ready: true, ticket: true });
  assert.equal(seen({ current: [invitation, yearly], ongoing: [{}] }).subscriptionId, "invitation", "a trip without its plan counts for the usual one");
  assert.equal(seen({ current: [invitation, yearly], ongoing: [{ subscriptionId: "invitation" }] }).subscriptionId, "yearly", "the invitation can still be out when the first bike is back");
  assert.equal(seen({ current: [invitation, yearly], finished: [{ subscriptionId: "invitation" }] }).ready, false);
  assert.equal(seen({ current: [yearly], finished: [{ subscriptionId: "yearly" }] , ongoing: [] }).subscriptionId, "yearly", "a yearly plan is never spent");
  assert.equal(seen({ current: [invitation, single, yearly] }).subscriptionId, "single");
  assert.equal(seen({ current: [{ ...invitation, isLocked: true }, yearly] }).ready, false);
  assert.deepEqual(seen({ future: [invitation] }), { subscriptionId: null, pending: true, ready: true, ticket: true });
});

test("a first ride keeps the usual plan even when an invitation ticket is listed first", () => {
  assert.equal(mainPlan([invitation, yearly])?.id, "yearly");
  assert.equal(mainPlan([invitation])?.id, "invitation");
  assert.equal(mainPlan([{ ...yearly, isLocked: true }]), null);
});

test("the route takes one code and nothing else", () => {
  assert.equal(invitationBodySchema.safeParse({ code: "A" }).success, true);
  for (const body of [{}, { code: "" }, { code: "A\n" }, { code: "a".repeat(201) }, { code: "A", offerId: 1 }]) assert.equal(invitationBodySchema.safeParse(body).success, false, JSON.stringify(body).slice(0, 40));
});

test("a free ticket is reused, then the price is read, and only then the code is spent", () => {
  const spend = /export async function spendInvitation[\s\S]*?\n\}/.exec(readFileSync("lib/velov.ts", "utf8"))![0];
  assert.ok(spend.indexOf("readSecondRide") < spend.indexOf("quoteInvitation") && spend.indexOf("quoteInvitation") < spend.indexOf("postInvitation"));
  assert.match(spend, /if \(refused\) return/);
});
