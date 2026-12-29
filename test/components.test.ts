import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { act, button, createElement as h, press, render, settle, type } from "./fixtures/dom.ts";
import type { Bike, Booking, Station, Trip } from "../lib/models.ts";
import type { PeriodStats, Stats } from "../lib/stats.ts";

const { renderToStaticMarkup: firstMarkup } = await import("react-dom/server");
const { Modal } = await import("../components/ui.tsx");
const { StatsView } = await import("../components/stats.tsx");
const { AccountPage } = await import("../components/dashboard.tsx");
const { StationBikes } = await import("../components/station-bikes.tsx");
const { Companion } = await import("../components/companion.tsx");
const { InviteFriend } = await import("../components/invite-friend.tsx");
const { AutoSpendSetting } = await import("../components/account-actions.tsx");
const { TripEndedSheet } = await import("../components/trip-sheet.tsx");
const { BikeActions, BookingsContext } = await import("../components/bike-actions.tsx");
const { ContactSupport, writeAboutTrip } = await import("../components/contact-support.tsx");
const { operations } = await import("../components/operations.ts");
const { ACCOUNT_HEADER, ONCE_HEADER, OPERATIONS_KEY, accountDigest } = await import("../lib/operations.ts");
const { promoKey } = await import("../lib/promo-storage.ts");
const { sessionGate } = await import("../lib/session-gate.ts");
const { starVote } = await import("../lib/trip-end.ts");

const ACCOUNT = "jean.dupont@example.com";
const digest = await accountDigest(ACCOUNT);
const realFetch = globalThis.fetch;
let calls: { method: string; url: string; body: unknown; account: string | null; once: string | null }[] = [];
let answers: Record<string, (body: unknown) => Response | Promise<Response>> = {};
let shown: Awaited<ReturnType<typeof render>> | null = null;

beforeEach(() => {
  calls = [];
  answers = {};
  localStorage.clear();
  operations.changed();
  sessionGate.end();
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const call = { method: init.method ?? "GET", url: String(url), body: init.body ? JSON.parse(String(init.body)) : null, account: new Headers(init.headers).get(ACCOUNT_HEADER), once: new Headers(init.headers).get(ONCE_HEADER) };
    calls.push(call);
    const known = Object.keys(answers).find((start) => `${call.method} ${call.url}`.startsWith(start));
    if (!known) throw new Error(`Unexpected request: ${call.method} ${call.url}`);
    return answers[known](call.body);
  }) as typeof fetch;
});
afterEach(async () => {
  await shown?.leave();
  shown = null;
  globalThis.fetch = realFetch;
  const sent = calls.filter((call) => call.method !== "GET").map((call) => call.once);
  for (const id of sent) assert.match(id ?? "", /^[\da-f-]{36}$/);
  assert.equal(new Set(sent).size, sent.length, "each confirmation has its own number");
});

const sentTo = (url: string) => calls.filter((call) => call.method === "POST" && call.url === url).map((call) => call.body);
const pageText = () => document.body.textContent ?? "";
const dialogs = () => [...document.querySelectorAll("dialog")];
const outcome = (extra: object = {}) => ({ ok: true, httpStatus: 200, transactionState: null, code: null, message: null, detail: null, ...extra });
const context = (extra: object = {}) => ({ bookings: [], changed() {}, unlocked() {}, released() {}, recheck: async () => null, email: ACCOUNT, riding: false, spent() {}, ...extra });
const station: Station = { id: "2002", number: 2002, name: "Bellecour", address: "", lat: 45.75, lon: 4.83, mechanical: 1, electrical: 0, stands: 5, open: true };
const bike: Bike = { number: 1234, type: "mechanical", standNumber: 4, status: "AVAILABLE", statusLabel: null, isReserved: true, rating: null, batteryPercent: null, frameId: null, lastTripAt: null, lastControlAt: null, nextCheckAt: null, lastSignalAt: null, nextReviewAt: null };
const booking = (endsAt: string): Booking => ({ id: "b-1", stationNumber: 2002, stationName: "Bellecour", standNumber: 4, bikeNumber: 1234, endsAt, lat: null, lon: null });

test("a dialog the browser forces shut while it must stay comes back, and closes when it may", async () => {
  let held = true, asked = 0;
  shown = await render(h(Modal, { titleId: "t", onClose: () => { asked += 1; }, children: "Envoi" }));
  const [dialog] = dialogs();
  await act(() => { dialog.close(); });
  await settle();
  assert.equal(dialog.open, true, "a second Escape never hides an action being sent");
  assert.equal(asked, 1);
  held = false;
  await shown.show(held ? null : h("p", null, "Fini"));
  assert.equal(dialogs().length, 0);
  assert.equal(document.body.style.overflow, "");
});

test("stacked dialogs give the page its scroll back, whatever closes first", async () => {
  const view = (first: boolean, second: boolean) => h("div", null, first ? h(Modal, { key: "1", titleId: "1", onClose() {}, children: "1" }) : null, second ? h(Modal, { key: "2", titleId: "2", onClose() {}, children: "2" }) : null);
  for (const steps of [[[false, false]], [[false, true], [false, false]], [[true, false], [false, false]]]) {
    shown = await render(view(true, false));
    await shown.show(view(true, true));
    for (const [first, second] of steps) {
      await shown.show(view(first, second));
      assert.equal(document.body.style.overflow, first || second ? "hidden" : "", JSON.stringify(steps));
    }
    await shown.leave();
  }
  shown = null;
});

test("a press that starts in a field and ends outside keeps the dialog; a press outside closes it", async () => {
  let asked = 0;
  shown = await render(h(Modal, { titleId: "t", onClose: () => { asked += 1; }, children: h("input") }));
  const [dialog] = dialogs();
  const fire = (target: Element, name: string) => act(() => { target.dispatchEvent(new PointerEvent(name, { bubbles: true })); });
  await fire(dialog.querySelector("input")!, "pointerdown");
  await fire(dialog, "click");
  assert.equal(asked, 0);
  await fire(dialog, "pointerdown");
  await fire(dialog, "click");
  assert.equal(asked, 1);
});

function period(count: number, unit: "day" | "month"): PeriodStats {
  const buckets = Array.from({ length: count }, (_, index) => ({ key: unit === "day" ? `2026-12-${String(index + 1).padStart(2, "0")}` : `2026-${String(index + 1).padStart(2, "0")}`, minutes: 10 + index, trips: 1 }));
  return { trips: count, minutes: 300, distance: { metres: 9_000, known: count }, co2Grams: 100, spentCents: 0, savedCents: 0, pointsEarned: 0, series: { unit, buckets }, heatmap: Array.from({ length: 7 }, () => Array<number>(24).fill(1)), bikeTypes: { electrical: 1, mechanical: 1, unknown: 0 }, records: { longestMinutes: 10, busiestDayTrips: 1, streakDays: 1, bike: null }, stations: [] };
}

test("changing the period while a bar shows its details never breaks the page", async () => {
  const stats: Stats = { periods: { "30d": period(30, "day"), "12m": period(12, "month"), all: period(12, "month") }, balance: 0, complete: true };
  shown = await render(h(StatsView, { stats }));
  const byKeyboard = async (element: Element) => { await act(() => { element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); }); await settle(); };
  const choose = async (label: string) => { await byKeyboard(document.querySelector(".select-trigger")!); await byKeyboard([...document.querySelectorAll("[role=option]")].find((item) => item.textContent === label)!); };
  await choose("30 derniers jours");
  await act(() => { document.querySelector(".chart")!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 630, clientY: 100 })); });
  assert.match(document.querySelector(".chart-tip")!.textContent!, /décembre/);
  await choose("12 derniers mois");
  assert.match(pageText(), /Temps à vélo par mois/);
  assert.equal(document.querySelector(".chart-tip"), null);
});

test("a booking that ran out no longer makes its bike the account’s own", async () => {
  answers["GET /api/stations/2002/bikes"] = () => Response.json([bike]);
  const view = (endsAt: number) => h(BookingsContext.Provider, { value: context({ bookings: [booking(new Date(Date.now() + endsAt).toISOString())] }), children: h(StationBikes, { station, onClose() {} }) });
  for (const [endsAt, labels] of [[60_000, ["Déverrouiller"]], [-60_000, []]] as const) {
    shown = await render(view(endsAt));
    await settle(20);
    await press(document.querySelector("[data-bike]")!);
    assert.deepEqual([...document.querySelectorAll(".bike-action button")].map((item) => item.textContent), labels);
    assert.equal(document.querySelectorAll(".bike-sheet .bike-reserved").length, endsAt > 0 ? 0 : 1);
    await shown.leave();
  }
  shown = null;
});

const place = { stationNumber: 2002, stationName: "Bellecour", standNumber: 4, bikeNumber: 1234, lat: null, lon: null };
const REFUSED = "Vélo’v n’a pas accepté cette invitation. Elle reste enregistrée.";
const keep = (codes: string[]) => localStorage.setItem(promoKey(digest), JSON.stringify(codes.map((code) => ({ code, createdAt: "2026-12-28T09:00:00Z" }))));
const kept = () => (JSON.parse(localStorage.getItem(promoKey(digest)) ?? "[]") as { code: string }[]).map((entry) => entry.code);

async function secondBike(extra: object = {}) {
  answers["GET /api/account/invitation"] ??= () => Response.json({ riding: true, ready: false, ticket: false, cost: 50, balance: 500 });
  answers["GET /api/trips/current"] ??= () => Response.json({ ongoing: [], latest: null, recent: [] });
  answers["POST /api/unlock"] ??= () => Response.json({ ...outcome({ transactionState: "OK" }), ongoing: null });
  shown = await render(h(BookingsContext.Provider, { value: context({ riding: true, ...extra }), children: h(BikeActions, { place, initial: "unlock", onDone() {} }) }));
  await settle(30);
}

test("a refused invitation gives way to the next one, whichever step refused it", async () => {
  for (const code of ["local.invitation.code", "local.invitation.refused", "local.invitation.price", "process.refused"]) {
    calls = [];
    localStorage.clear();
    keep(["OLD", "GOOD"]);
    answers["POST /api/account/invitation"] = (body) => Response.json((body as { code: string }).code === "GOOD" ? { ...outcome(), converted: true } : { ...outcome({ ok: false, httpStatus: 400, code, message: REFUSED }), converted: false });
    await secondBike();
    await press("Confirmer", 30);
    assert.match(pageText(), /n’a pas accepté cette invitation/);
    assert.equal(sentTo("/api/unlock").length, 0);
    assert.deepEqual(kept(), ["GOOD", "OLD"], "the refused code goes last, for the next time too");
    await press("Réessayer", 30);
    assert.deepEqual(sentTo("/api/account/invitation"), [{ code: "OLD" }, { code: "GOOD" }], code);
    assert.deepEqual(sentTo("/api/unlock"), [{ stationNumber: 2002, standNumber: 4, bikeNumber: 1234, second: true }]);
    assert.deepEqual(kept(), ["OLD"], "the used code leaves, the refused one stays");
    await shown!.leave();
  }
  shown = null;
});

test("once every saved invitation is refused, the screen names the price of a new one, and never sells two in a row", async () => {
  keep(["OLD"]);
  answers["POST /api/account/invitation"] = () => Response.json({ ...outcome({ ok: false, httpStatus: 400, code: "local.invitation.code", message: REFUSED }), converted: false });
  answers["POST /api/account/promocode"] = () => Response.json({ ...outcome(), promoCode: "NEW" });
  await secondBike();
  await press("Confirmer", 30);
  assert.match(pageText(), /ce vélo utilisera une invitation à 50\u00a0points/);
  assert.equal(sentTo("/api/account/promocode").length, 0, "nothing is bought before a new confirmation");
  await press("Réessayer", 30);
  assert.deepEqual(sentTo("/api/account/promocode"), [{ expectedCost: 50 }]);
  assert.deepEqual(kept(), ["OLD", "NEW"], "a code that was paid stays, even refused");
  assert.doesNotMatch(pageText(), /points/);
  await press("Réessayer", 30);
  assert.match(pageText(), /Terminez votre trajet/);
  assert.equal(sentTo("/api/account/promocode").length, 1);
  assert.equal(sentTo("/api/unlock").length, 0);
});

test("a refusal that does not blame the code itself never leads to spending points", async () => {
  keep(["OLD"]);
  answers["POST /api/account/invitation"] = () => Response.json({ ...outcome({ ok: false, httpStatus: 400, code: "local.invitation.refused", message: REFUSED }), converted: false });
  await secondBike();
  await press("Confirmer", 30);
  assert.doesNotMatch(pageText(), /points/);
  await press("Réessayer", 30);
  assert.match(pageText(), /Terminez votre trajet/);
  assert.equal(sentTo("/api/account/invitation").length, 1);
  assert.equal(sentTo("/api/account/promocode").length, 0);
});

test("a purchase that failed stops there, even when its answer holds a code", async () => {
  answers["POST /api/account/promocode"] = () => Response.json({ ...outcome({ ok: false, httpStatus: 400, code: "rewards.refused", message: "Refusé." }), promoCode: "ODD" });
  await secondBike();
  await press("Confirmer", 30);
  assert.equal(sentTo("/api/account/invitation").length, 0);
  assert.equal(sentTo("/api/unlock").length, 0);
});

test("an invitation that was not needed stays saved", async () => {
  keep(["SPARE"]);
  answers["POST /api/account/invitation"] = () => Response.json({ ...outcome(), converted: false });
  await secondBike();
  await press("Confirmer", 30);
  assert.equal(sentTo("/api/unlock").length, 1);
  assert.deepEqual(kept(), ["SPARE"]);
});
