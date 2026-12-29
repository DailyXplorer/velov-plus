import assert from "node:assert/strict";
import { register } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { NextRequest } from "next/server.js";
import { answerWrites, writes } from "./fixtures/write-transport.ts";
import { tokensOf } from "./fixtures/account.ts";

register("./fixtures/app-loader.mjs", import.meta.url);
const bookings = await import("../app/api/bookings/route.ts");
const dashboard = await import("../app/api/dashboard/route.ts");

const realFetch = globalThis.fetch;
beforeEach(() => { globalThis.fetch = (async () => new Response(null, { status: 502 })) as typeof fetch; });
afterEach(() => { globalThis.fetch = realFetch; answerWrites(null); });

const request = (path: string, refresh: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
  new NextRequest(`https://app.example${path}`, { ...init, headers: { ...init.headers, host: "app.example", cookie: `vv_refresh=${refresh}; vv_device=device-0123456789abcdef` } });

test("a renewal that succeeded reaches the browser even when Vélo’v’s keys cannot be read", async () => {
  const tokens = await tokensOf("person@example.com", "second");
  answerWrites(() => Response.json(tokens));
  const response = await dashboard.GET(request("/api/dashboard", "first"));
  assert.equal(response.status, 503);
  assert.equal(writes.length, 1);
  assert.equal(response.cookies.get("vv_refresh")?.value, "second", "the first token is spent: without this one the session is lost");
  assert.equal(response.cookies.get("vv_access")?.value, tokens.access_token);
  assert.equal(response.cookies.get("vv_device")?.value, "device-0123456789abcdef");
});

test("a write stopped before it leaves hands over the renewed tokens too", async () => {
  const tokens = await tokensOf("person@example.com", "fourth");
  answerWrites(() => Response.json(tokens));
  const response = await bookings.POST(request("/api/bookings", "third", { method: "POST", headers: { origin: "https://app.example", "content-type": "application/json" }, body: JSON.stringify({ stationNumber: 2002, bikeNumber: 20449 }) }));
  assert.equal(response.status, 424);
  assert.deepEqual(await response.json(), { error: "Vélo’v ne répond pas. Rien n’a été envoyé.", code: "local.unavailable" });
  assert.equal(writes.length, 1, "only the renewal left");
  assert.ok(response.headers.getSetCookie().some((cookie) => cookie.startsWith("vv_refresh=fourth;")));
});
