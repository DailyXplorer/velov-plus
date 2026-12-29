import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { NextRequest } from "next/server.js";
import { answerWrites, writes } from "./fixtures/write-transport.ts";
import { accessToken, certsAnswer, tokensOf } from "./fixtures/account.ts";

register("./fixtures/app-loader.mjs", import.meta.url);
const stats = await import("../app/api/stats/route.ts");
const receipts = await import("../app/api/account/receipts/route.ts");
const current = await import("../app/api/trips/current/route.ts");
const dashboard = await import("../app/api/dashboard/route.ts");
const bookings = await import("../app/api/bookings/route.ts");
const promocode = await import("../app/api/account/promocode/route.ts");
const rewards = await import("../app/api/account/rewards/route.ts");
const via = await import("../app/api/account/via/route.ts");
const invitation = await import("../app/api/account/invitation/route.ts");
const renewal = await import("../app/api/account/auto-renewal/route.ts");
const { login } = await import("../lib/auth-protocol.ts");
const { ACCOUNT_HEADER, ONCE_HEADER, accountDigest } = await import("../lib/operations.ts");
const { INVITATION_OFFER } = await import("../lib/guesses.ts");

const ACCOUNT = "3f0b1c52-7a57-4c42-9a29-0d6f0a5f3c11";
const realFetch = globalThis.fetch;
const reads: string[] = [];
let answers: Record<string, unknown> = {};

beforeEach(() => {
  reads.length = 0;
  answers = {};
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/certs")) return certsAnswer();
    if (url.endsWith("/client_tokens")) return Response.json({ accessToken: "app-token" });
    reads.push(url);
    if (url.endsWith("/id")) return Response.json(ACCOUNT);
    const known = Object.keys(answers).find((end) => url.split("/contracts/lyon")[1].startsWith(end));
    return known === undefined ? new Response(null, { status: 404 }) : Response.json(answers[known]);
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; answerWrites(null); });

async function request(path: string, { method = "GET", body, account = "person@example.com", origin = "https://app.example", claims = {} }: { method?: string; body?: unknown; account?: string | null; origin?: string | null; claims?: Record<string, unknown> } = {}) {
  const headers = new Headers({ host: "app.example", cookie: `vv_access=${await accessToken("person@example.com", claims)}` });
  if (account) headers.set(ACCOUNT_HEADER, await accountDigest(account));
  if (origin) headers.set("origin", origin);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new NextRequest(`https://app.example${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

const changed = { error: "Le compte a changé dans un autre onglet. Rechargez la page.", code: "local.account.changed" };

test("statistics asked for another account are refused before anything is read", async () => {
  const response = await stats.GET(await request("/api/stats", { account: "other@example.com" }));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), changed);
  assert.deepEqual(reads, []);
});

test("statistics asked again after a ride never join a read started before it", async () => {
  const answered = globalThis.fetch;
  let started = 0, release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  globalThis.fetch = (async (input: string | URL | Request) => {
    if (String(input instanceof Request ? input.url : input).includes("/trips?")) { started += 1; await held; }
    return answered(input);
  }) as typeof fetch;
  const first = stats.GET(await request("/api/stats"));
  const joined = stats.GET(await request("/api/stats"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  const alone = started;
  const later = stats.GET(await request("/api/stats?after=5000"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  const both = started;
  release();
  await Promise.all([first, joined, later]);
  assert.ok(alone > 0);
  assert.equal(both, alone * 2);
});

test("a receipt asked for another account is refused before anything is sent", async () => {
  const response = await receipts.POST(await request("/api/account/receipts", { method: "POST", body: { subscriptionId: "sub-1", periodId: "period-1" }, account: "other@example.com" }));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), changed);
  assert.deepEqual(reads, []);
  assert.equal(writes.length, 0);
});

test("the trips read after an uncertain unlock name the last rides, not only the latest one", async () => {
  const ride = (id: string, bikeNumber: number, from: string, to: string) => ({ id, status: "FINISHED", bikeNumber, startDateTime: from, endDateTime: to });
  answers = {
    [`/accounts/${ACCOUNT}/trips/ongoing`]: [],
    [`/accounts/${ACCOUNT}/trips?status=FINISHED`]: [ride("t-1", 20449, "2026-10-29T12:00:10", "2026-10-29T12:05:00"), ride("t-2", 111, "2026-10-29T12:10:00", "2026-10-29T12:20:00")]
  };
  const body = await (await current.GET(await request("/api/trips/current"))).json();
  assert.equal(body.latest.id, "t-2");
  assert.deepEqual(body.recent.map((trip: { id: string }) => trip.id), ["t-2", "t-1"]);
});

test("a points history that cannot be read is said to be unavailable, never empty", async () => {
  answers = { [`/accounts/${ACCOUNT}/rewards/history?page=0`]: { content: [] }, [`/accounts/${ACCOUNT}/rewards`]: { balance: 42 }, [`/accounts/${ACCOUNT}/`]: [], [`/accounts/${ACCOUNT}`]: { email: "person@example.com" } };
  const read = async () => (await dashboard.GET(await request("/api/dashboard"))).json();
  assert.deepEqual((await read()).rewards.movements, []);
  answers[`/accounts/${ACCOUNT}/rewards/history?page=0`] = { error: "maintenance" };
  const { rewards } = await read();
  assert.equal(rewards.balance, 42);
  assert.equal(rewards.movements, null);
  const page = readFileSync("components/dashboard.tsx", "utf8");
  assert.match(page, /\{!movements \? <EmptyState>Votre historique de points est momentanément indisponible\.<\/EmptyState> : null\}/);
  assert.match(page, /\{movements\?\.length === 0 \? <EmptyState>Vous n’avez pas encore gagné ni dépensé de points\.<\/EmptyState> : null\}/);
});

type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

test("no route that changes something answers another website, or a request without an origin", async () => {
  const files = readdirSync("app/api", { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith("route.ts"));
  let checked = 0;
  for (const file of files) {
    const route = await import(`../app/api/${file}`) as Record<string, unknown>;
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const handler = route[method];
      if (typeof handler !== "function") continue;
      checked += 1;
      for (const origin of ["https://evil.example", "https://app.example.evil.example", "http://app.example", null]) {
        const response = await (handler as Handler)(await request(`/api/${file}`, { method, body: {}, origin }), { params: Promise.resolve({ id: "trip-1", number: "2002" }) });
        assert.equal(response.status, 403, `${method} ${file} ${origin}`);
        assert.deepEqual(response.headers.getSetCookie(), [], `${method} ${file} ${origin}`);
      }
    }
  }
  assert.equal(checked, 16, "a new route is checked too: update this count");
  assert.deepEqual([reads, writes], [[], []]);
});

const SUBSCRIPTION = { id: "sub-1", type: "LT", isLocked: false, periods: [{ id: "period-1", offerId: 1, renewalDetails: { autoRenewalValue: true, autoRenewalBtn: true } }] };
const current1 = `/accounts/${ACCOUNT}/subscriptions?periods=CURRENT`;
const BIKE = { id: "bike-1", number: 20449, type: "ELECTRICAL", standNumber: 12, status: "AVAILABLE", isReserved: false };
const booked = { id: "booking-1", stationNumber: 2002, standNumber: 12, bikeId: "bike-1", endTime: "2026-10-29T12:15:00" };
const book = async () => (await bookings.POST(await request("/api/bookings", { method: "POST", body: { stationNumber: 2002, bikeNumber: 20449 } })));

test("a confirmation the browser sends again after a lost connection books once, and gets the answer of the first", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  answerWrites(async () => { await held; return Response.json(booked, { status: 201 }); });
  answers = { [current1]: [SUBSCRIPTION], "/stations/2002": { id: "station-1" }, "/bikes?stationNumber=2002": [BIKE] };
  const asked = await request("/api/bookings", { method: "POST", body: { stationNumber: 2002, bikeNumber: 20449 } });
  const send = (id: string, cookie = asked.headers.get("cookie")!) => {
    const headers = new Headers(asked.headers);
    headers.set(ONCE_HEADER, id);
    headers.set("cookie", cookie);
    return bookings.POST(new NextRequest(asked.url, { method: "POST", headers, body: JSON.stringify({ stationNumber: 2002, bikeNumber: 20449 }) }));
  };
  const id = "0d2c7c3e-6f0a-4f65-9a7e-6a1b8f3f2c11";
  const both = [send(id), send(id)];
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  const [first, second] = await Promise.all((await Promise.all(both)).map((response) => response.json()));
  assert.equal(first.ok, true);
  assert.deepEqual(second, first);
  assert.deepEqual(await (await send(id)).json(), first, "a copy that arrives after the answer gets it too");
  assert.equal(writes.length, 1);
  await send(id, `${asked.headers.get("cookie")}; other=1`);
  assert.equal(writes.length, 2, "an answer only goes back to the session that asked");
  await send("5b1f0c9a-2d3e-4b7a-8c6d-7e8f9a0b1c22");
  assert.equal(writes.length, 3, "a new confirmation is a new request");
});

test("every route that writes to the account answers a request sent twice once", () => {
  const routes = readdirSync("app/api", { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith("route.ts") && !file.startsWith("auth/") && file !== "account/receipts/route.ts");
  const writing = routes.map((file) => readFileSync(`app/api/${file}`, "utf8")).filter((text) => text.includes("requireSameOrigin("));
  assert.equal(writing.length, 11);
  for (const text of writing) {
    assert.doesNotMatch(text, /export (async )?function (POST|PATCH|PUT|DELETE)/);
    assert.match(text, /export const (POST|PATCH) = once\(/);
  }
  for (const [file, sends] of [["lib/bike-action.ts", 1], ["lib/promo-client.ts", 1], ["lib/trip-end.ts", 1], ["components/account-actions.tsx", 1], ["components/auto-renewal.tsx", 1], ["components/contact-support.tsx", 1], ["components/via-action.tsx", 1]] as const) {
    assert.equal(readFileSync(file, "utf8").split("...onceHeader()").length - 1, sends, `${file} numbers what it sends`);
  }
});

test("a booking leaves once, only for a free bike on a stand and an account with a subscription", async () => {
  answerWrites(() => Response.json(booked, { status: 201 }));
  const ready = { [current1]: [SUBSCRIPTION], "/stations/2002": { id: "station-1" }, "/bikes?stationNumber=2002": [BIKE] };
  for (const [change, code] of [
    [{ [current1]: [] }, "local.no.subscription"], [{ [current1]: [{ ...SUBSCRIPTION, isLocked: true }] }, "local.no.subscription"],
    [{ "/bikes?stationNumber=2002": [] }, "local.bike.gone"], [{ "/bikes?stationNumber=2002": [{ ...BIKE, status: "MAINTENANCE" }] }, "local.bike.gone"],
    [{ "/bikes?stationNumber=2002": [{ ...BIKE, isReserved: true }] }, "local.bike.reserved"], [{ "/bikes?stationNumber=2002": [{ ...BIKE, standNumber: null }] }, "local.bike.no.stand"]
  ] as const) {
    answers = { ...ready, ...change };
    const refused = await (await book()).json();
    assert.deepEqual([refused.ok, refused.code], [false, code]);
  }
  assert.equal(writes.length, 0);
  answers = ready;
  const accepted = await (await book()).json();
  assert.deepEqual([accepted.ok, accepted.booking.bikeNumber, writes.length], [true, 20449, 1]);
  assert.match(writes[0].url, new RegExp(`/accounts/${ACCOUNT}/bookings$`));
});

test("an invite code is paid only at the price confirmed, with enough points", async () => {
  answerWrites(() => Response.json({ promoCode: "INVITE-EXAMPLE", rewardsSpent: 50 }));
  const pay = async (expectedCost: number) => (await promocode.POST(await request("/api/account/promocode", { method: "POST", body: { expectedCost } }))).json();
  const rule = { name: "PROMOCODE", enable: true, reward: 50, type: "CONSUME" };
  for (const [rules, balance, code] of [[[{ ...rule, reward: 80 }], 200, "local.promo.price.changed"], [[{ ...rule, enable: false }], 200, "local.promo.price.changed"], [[], 200, "local.promo.price.changed"], [[rule], 49, "local.promo.balance"]] as const) {
    answers = { "/rewards/configurations": rules, [`/accounts/${ACCOUNT}/rewards`]: { balance } };
    assert.equal((await pay(50)).code, code);
  }
  assert.equal(writes.length, 0);
  answers = { "/rewards/configurations": [rule], [`/accounts/${ACCOUNT}/rewards`]: { balance: 50 } };
  assert.equal((await pay(50)).promoCode, "INVITE-EXAMPLE");
  assert.equal(writes.length, 1);
});

test("an invitation becomes a ticket once, only during a ride of the account shown, and only for a price of zero", async () => {
  const future = `/accounts/${ACCOUNT}/subscriptions?periods=FUTURE`;
  const ticket = { ...SUBSCRIPTION, id: "ticket-1", type: "ST", periods: [{ id: "period-2", offerId: INVITATION_OFFER }] };
  const ready = { [current1]: [SUBSCRIPTION], [future]: [], [`/accounts/${ACCOUNT}/trips/ongoing`]: [{ id: "t-1", status: "STARTED", subscriptionId: "sub-1", bikeNumber: 111 }] };
  const convert = async (account?: string) => (await invitation.POST(await request("/api/account/invitation", { method: "POST", body: { code: "INVITE-EXAMPLE" }, ...(account ? { account } : {}) }))).json();
  let price = 100;
  answerWrites((url) => {
    if (url.endsWith("/packages")) return Response.json({ offerId: INVITATION_OFFER, finalPrice: price });
    answers[future] = [ticket];
    return Response.json({ inError: false });
  });
  answers = { ...ready };
  assert.equal((await convert("other@example.com")).code, "local.account.changed");
  assert.equal(writes.length, 0);
  assert.equal((await convert()).code, "local.invitation.price");
  assert.deepEqual(writes.map(({ url }) => url.split("/").at(-1)), ["packages"]);
  price = 0;
  const { ok, converted } = await convert();
  assert.deepEqual([ok, converted], [true, true]);
  assert.deepEqual(writes.map(({ url }) => url.split("/").at(-1)), ["packages", "packages", "processes"]);
  assert.deepEqual([(await convert()).converted, writes.length], [false, 3], "a ticket already waiting is never bought again");
});

test("« 15 minutes de plus » leaves only for one ongoing ride and a station that is open and full", async () => {
  answerWrites(() => Response.json({ transactionState: "OK" }));
  const ask = async () => (await via.POST(await request("/api/account/via", { method: "POST", body: { stationNumber: 2002 } }))).json();
  const station = { id: "station-1", number: 2002, open: true, availabilities: { main: { stands: 0 } } };
  const renting = (id: string) => `/accounts/${ACCOUNT}/subscriptions/${id}/rentbike`;
  const ready = { [current1]: [SUBSCRIPTION, { ...SUBSCRIPTION, id: "sub-2" }], [renting("sub-1")]: true, [renting("sub-2")]: false, "/stations/2002": station };
  for (const [change, code] of [
    [{ [renting("sub-1")]: false }, "local.via.trip"], [{ [renting("sub-2")]: true }, "local.via.trip"],
    [{ "/stations/2002": { ...station, open: false } }, "local.via.not.full"], [{ "/stations/2002": { ...station, availabilities: { main: { stands: 1 } } } }, "local.via.not.full"]
  ] as const) {
    answers = { ...ready, ...change };
    assert.equal((await ask()).code, code);
  }
  assert.equal(writes.length, 0);
  answers = ready;
  assert.equal((await ask()).ok, true);
  assert.equal(writes.length, 1);
  assert.match(writes[0].url, /\/subscriptions\/sub-1\//);
});

test("the automatic renewal is never changed when Vélo’v does not offer the switch", async () => {
  answerWrites(() => Response.json({}));
  const change = async () => (await renewal.PATCH(await request("/api/account/auto-renewal", { method: "PATCH", body: { subscriptionId: "sub-1", autoRenewal: false } }))).json();
  const details = SUBSCRIPTION.periods[0].renewalDetails;
  for (const subscription of [{ ...SUBSCRIPTION, isLocked: true }, { ...SUBSCRIPTION, id: "sub-2" }, ...[{ ...details, autoRenewalBtn: false }, { ...details, autoRenewalValue: null }, null].map((renewalDetails) => ({ ...SUBSCRIPTION, periods: [{ ...SUBSCRIPTION.periods[0], renewalDetails }] }))]) {
    answers = { [current1]: [subscription] };
    assert.equal((await change()).code, "local.renewal.not.allowed");
  }
  assert.equal(writes.length, 0);
});

test("a token made for another application never opens an account", async () => {
  const response = await stats.GET(await request("/api/stats", { claims: { azp: "another-client" } }));
  assert.equal(response.status, 401);
  assert.deepEqual(reads, []);
});

test("tokens renewed before a booking come back with its answer, in cookies no script can read", async () => {
  const tokens = await tokensOf("person@example.com", "renewed-by-booking");
  answerWrites((url) => url.endsWith("/token") ? Response.json(tokens) : Response.json(booked, { status: 201 }));
  answers = { [current1]: [SUBSCRIPTION], "/stations/2002": { id: "station-1" }, "/bikes?stationNumber=2002": [BIKE] };
  const asked = await request("/api/bookings", { method: "POST", body: { stationNumber: 2002, bikeNumber: 20449 } });
  asked.cookies.delete("vv_access");
  asked.cookies.set("vv_refresh", "spent-by-booking");
  const response = await bookings.POST(asked);
  assert.equal((await response.json()).ok, true);
  const cookies = response.headers.getSetCookie();
  assert.deepEqual(cookies.map((cookie) => cookie.split("=")[0]).sort(), ["vv_access", "vv_identity", "vv_refresh"]);
  for (const cookie of cookies) {
    assert.match(cookie, /; HttpOnly/i, cookie.split("=")[0]);
    assert.match(cookie, /; SameSite=(lax|strict)/i, cookie.split("=")[0]);
  }
  assert.match(readFileSync("lib/session.ts", "utf8"), /secure: process\.env\.NODE_ENV === "production"/);
});

test("a login answered with someone else’s identity token is refused", async () => {
  const form = (id: string) => `<form id="${id}" action="/realms/vls-default/login-actions/authenticate"></form>`;
  const attempt = (nonceOf: (nonce: string) => string) => {
    let asked = new URLSearchParams();
    return login({ email: "person@example.com", code: "000000" }, "device-0123456789abcdef", (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.endsWith("/auth")) { asked = url.searchParams; return new Response(form("kc-form-login")); }
      if (url.pathname.endsWith("/authenticate")) return new Response(null, { status: 302, headers: { location: `${asked.get("redirect_uri")}?state=${asked.get("state")}&code=code` } });
      assert.equal(init?.method, "POST");
      const identity = await accessToken("person@example.com", { aud: "vls-web-lyon", nonce: nonceOf(asked.get("nonce") ?? "") });
      return Response.json({ ...await tokensOf("person@example.com", "refresh"), id_token: identity });
    }) as typeof fetch);
  };
  await assert.rejects(attempt(() => "another-nonce"), { code: "protocol" });
  assert.equal((await attempt((nonce) => nonce)).tokens.refresh_token, "refresh");
});

test("a ride going on hides no history from the check of a second unlock, and costs no extra read to the regular one", async () => {
  const past = `/accounts/${ACCOUNT}/trips?status=FINISHED`;
  answers = {
    [`/accounts/${ACCOUNT}/trips/ongoing`]: [{ id: "t-1", status: "STARTED", bikeNumber: 111, startDateTime: "2026-10-29T11:40:00" }],
    [past]: [{ id: "t-2", status: "FINISHED", bikeNumber: 20449, startDateTime: "2026-10-29T12:00:10", endDateTime: "2026-10-29T12:01:00" }]
  };
  const read = async (query: string) => (await current.GET(await request(`/api/trips/current${query}`))).json();
  const regular = await read("");
  assert.deepEqual([regular.ongoing.length, regular.recent, reads.some((url) => url.includes(past))], [1, undefined, false]);
  const asked = await read("?history=1");
  assert.deepEqual([asked.ongoing.map((trip: { id: string }) => trip.id), asked.recent.map((trip: { id: string }) => trip.id)], [["t-1"], ["t-2"]]);
  delete answers[past];
  const failed = await read("?history=1");
  assert.deepEqual([failed.ongoing.length, failed.recent], [1, undefined], "a history that fails never hides the ride");
});

test("the trips read after an uncertain unlock include the ones cancelled or in error", async () => {
  const past = `/accounts/${ACCOUNT}/trips?status=FINISHED&status=ERROR&status=REVERSED`;
  answers = {
    [`/accounts/${ACCOUNT}/trips/ongoing`]: [],
    [past]: [{ id: "t-1", status: "FINISHED", bikeNumber: 111, startDateTime: "2026-10-29T11:00:00", endDateTime: "2026-10-29T11:10:00" }, { id: "t-2", status: "ERROR", bikeNumber: 20449, startDateTime: "2026-10-29T12:00:10" }]
  };
  const body = await (await current.GET(await request("/api/trips/current"))).json();
  assert.ok(reads.some((url) => url.endsWith(past)));
  assert.deepEqual(body.recent.map((trip: { id: string }) => trip.id), ["t-2", "t-1"], "a ride without an end counts from its start");
  assert.equal(body.latest.id, "t-1", "only a finished ride is offered for rating");
});

test("an invitation left uncertain for months can still be checked", async () => {
  answers = { [`/accounts/${ACCOUNT}/rewards/history?page=0`]: { content: [], totalPages: 1 } };
  const since = (at: number) => async () => (await rewards.GET(await request(`/api/account/rewards?since=${at}`))).status;
  assert.equal(await since(Date.now() - 200 * 86_400_000)(), 200);
  for (const at of [0, -1, 1.5, Date.now() + 86_400_000]) assert.equal(await since(at)(), 400, String(at));
});

test("a second bike leaves on the plan that carries no ride, the first one on the usual plan", async () => {
  const unlock = await import("../app/api/unlock/route.ts");
  answers = {
    [`/accounts/${ACCOUNT}/subscriptions?periods=CURRENT`]: [{ id: "main", type: "LT", periods: [{ id: "p-1", offerId: 1 }] }, { id: "ticket", type: "ST", periods: [{ id: "p-2", offerId: INVITATION_OFFER }] }],
    [`/accounts/${ACCOUNT}/subscriptions?periods=FUTURE`]: [],
    [`/accounts/${ACCOUNT}/trips/ongoing`]: [{ id: "t-1", status: "STARTED", bikeNumber: 1, subscriptionId: "main", startDateTime: "2026-10-29T12:00:10" }],
    [`/accounts/${ACCOUNT}/trips?status=FINISHED`]: []
  };
  answerWrites(() => Response.json({ transactionState: "OK" }));
  for (const [second, plan] of [[false, "main"], [true, "ticket"]] as const) {
    writes.length = 0;
    await unlock.POST(await request("/api/unlock", { method: "POST", body: { stationNumber: 2002, standNumber: 4, bikeNumber: 1234, ...(second ? { second } : {}) } }));
    assert.equal(writes.length, 1);
    assert.ok(writes[0].url.endsWith(`/accounts/${ACCOUNT}/subscriptions/${plan}/trips`), writes[0].url);
  }
});
