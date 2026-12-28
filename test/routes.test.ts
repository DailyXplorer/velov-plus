import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { NextRequest } from "next/server.js";
import { answerWrites, writes } from "./fixtures/write-transport.ts";
import { accessToken, certsAnswer } from "./fixtures/account.ts";

register("./fixtures/app-loader.mjs", import.meta.url);
const stats = await import("../app/api/stats/route.ts");
const receipts = await import("../app/api/account/receipts/route.ts");
const current = await import("../app/api/trips/current/route.ts");
const dashboard = await import("../app/api/dashboard/route.ts");
const { ACCOUNT_HEADER, accountDigest } = await import("../lib/operations.ts");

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

test("a receipt asked for another account is refused before anything is sent", async () => {
  const response = await receipts.POST(await request("/api/account/receipts", { method: "POST", body: { subscriptionId: "sub-1", periodId: "period-1" }, account: "other@example.com" }));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), changed);
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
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
