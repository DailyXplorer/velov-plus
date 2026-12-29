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

function account(updatedAt: string, autoRenewal: boolean) {
  return {
    profile: { email: ACCOUNT, firstName: "Jean", lastName: "Dupont", favorites: [], locked: false, complete: true, address: null, addressComplement: null, zipCode: null, city: null, country: "FR", phoneNumber: null },
    rewards: { balance: 0, total: 0, autoSpend: false, movements: [], rules: [] }, subscription: { id: "sub-1", title: "Plus 1 an", type: "LT", validUntil: null, active: true, autoRenewal, autoRenewalAllowed: true },
    paymentValid: true, receipts: [], trips: [], ongoing: [], bookings: 0, updatedAt, warnings: []
  };
}

test("the question about the automatic renewal survives a reload of the account, and closes once its answer changed", async () => {
  const view = (at: string, value: boolean) => h(AccountPage, { data: account(at, value), onSaved() {}, onRenewal() {} });
  shown = await render(view("2026-12-28T10:00:00Z", false));
  await press("Renouvellement automatique");
  assert.match(dialogs()[0].textContent!, /Activer le renouvellement/);
  await shown.show(view("2026-12-28T10:01:00Z", false));
  assert.match(dialogs()[0].textContent!, /Activer le renouvellement/);
  await shown.show(view("2026-12-28T10:02:00Z", true));
  assert.equal(dialogs().length, 0, "a question never turns into its opposite under the finger");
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

test("a click meant for « Vérifier » on the invitation never unlocks the bike", async () => {
  const held = outcome({ ok: false, httpStatus: 0, code: "network", message: "Vélo’v ne répond pas." });
  localStorage.setItem(OPERATIONS_KEY, JSON.stringify({ [`ticket:${digest}`]: { id: "op-1", status: "uncertain", at: Date.now() - 1_000, keep: true, outcome: held, meta: { code: "GOOD", sentAt: Date.now() - 1_000 } } }));
  operations.changed();
  let ready = false;
  answers["GET /api/account/invitation"] = () => Response.json({ riding: true, ready, ticket: ready, cost: 50, balance: 500 });
  await secondBike();
  assert.ok(button("Vérifier"));
  ready = true;
  await press("Vérifier", 30);
  await press("Confirmer", 30);
  assert.equal(sentTo("/api/unlock").length, 0);
  await settle(850);
  await press("Confirmer", 30);
  assert.equal(sentTo("/api/unlock").length, 1);
});

test("a second message typed after an unconfirmed one is never erased", async () => {
  answers["POST /api/account/contact"] = () => Response.json(outcome({ ok: false, code: "local.unconfirmed", message: "Vélo’v n’a pas confirmé l’envoi." }));
  const trip = { id: "t-1", token: "TOKEN", startedAt: "2026-12-28T10:00:00Z", startStation: "Bellecour" } as Trip;
  shown = await render(h(ContactSupport, { trips: [trip], account: ACCOUNT }));
  await settle(20);
  const field = () => document.querySelector("textarea")!;
  await press("Écrire au service client");
  await type(field(), "Premier message\n");
  await press("Envoyer");
  await press("Confirmer", 20);
  assert.match(pageText(), /n’a pas confirmé l’envoi/);
  await press("Écrire un nouveau message", 20);
  assert.equal(field().value, "", "the message already sent is cleared");
  await type(field(), "Premier message");
  await press("Envoyer");
  await press("Confirmer", 20);
  await press("Fermer");
  await act(() => writeAboutTrip("t-1"));
  await type(field(), "Second message");
  await press("Envoyer");
  await press("Écrire un nouveau message", 20);
  assert.equal(field().value, "Second message");
  assert.match(document.querySelectorAll(".contact-form .select-value")[1].querySelector("span:not([aria-hidden])")!.textContent!, /Bellecour/);
  assert.equal(sentTo("/api/account/contact").length, 2);
});

function uncertain(key: string, meta: Record<string, string | number>, age = 5 * 60_000) {
  localStorage.setItem(OPERATIONS_KEY, JSON.stringify({ [key]: { id: "op-1", status: "uncertain", at: Date.now() - age, keep: true, outcome: outcome({ ok: false, httpStatus: 0, code: "network", message: "Vélo’v ne répond pas." }), meta } }));
  operations.changed();
}

function ride(id: string, extra: object = {}) {
  return {
    id, status: "FINISHED", startedAt: new Date(Date.now() - 30 * 60_000).toISOString(), endedAt: new Date(Date.now() - 10 * 60_000).toISOString(), startStation: "Bellecour", endStation: "Part-Dieu", startStationNumber: 2002, endStationNumber: 3001, startStand: 1, endStand: 2,
    distance: 2000, bikeNumber: 1234, bikeType: "mechanical", duration: 20, price: 0, fullPrice: 0, discount: 0, pointsEarned: 0, pointsSpent: 0, litigious: false, isRated: false, token: null, origin: null, ...extra
  } as Trip;
}

async function checkThenTapTwice(check: string, confirm: string, sent: () => unknown[]) {
  await press(check, 20);
  await press(confirm, 20);
  assert.equal(sent().length, 0, "the second tap was meant for the check");
  await settle(850);
  await press(confirm, 20);
  assert.equal(sent().length, 1);
}
const sentBy = (method: string, start: string) => () => calls.filter((call) => call.method === method && call.url.startsWith(start));

test("a second tap on a check that settles never sends the action that takes its place", async () => {
  const unchanged = () => Response.json(account("2026-12-28T10:00:00Z", false));

  uncertain(`renewal:${digest}:sub-1`, { wanted: 1 });
  answers["GET /api/dashboard"] = unchanged;
  answers["PATCH /api/account/auto-renewal"] = () => Response.json({ ...outcome(), autoRenewal: true, autoRenewalAllowed: true, verified: true });
  shown = await render(h(AccountPage, { data: account("2026-12-28T10:00:00Z", false), onSaved() {}, onRenewal() {} }));
  await settle(20);
  await press("Renouvellement automatique");
  await checkThenTapTwice("Vérifier", "Confirmer", sentBy("PATCH", "/api/account/auto-renewal"));
  assert.deepEqual(calls.at(-1)!.body, { subscriptionId: "sub-1", autoRenewal: true });
  await shown.leave();

  localStorage.clear();
  uncertain(`autoSpend:${digest}`, { wanted: 1 });
  answers["PATCH /api/account/rewards"] = () => Response.json({ ...outcome(), autoSpend: true });
  const saved: boolean[] = [];
  shown = await render(h(AutoSpendSetting, { value: false, account: ACCOUNT, onChanged: (value: boolean) => { saved.push(value); } }));
  await settle(20);
  await press("Utilisation automatique des points");
  await press("Vérifier", 20);
  assert.deepEqual(saved, [], "a change Vélo’v did not keep is never announced as saved");
  assert.equal(dialogs().length, 1);
  await press("Confirmer", 20);
  assert.equal(sentBy("PATCH", "/api/account/rewards")().length, 0);
  await settle(850);
  await press("Confirmer", 20);
  assert.deepEqual(saved, [true]);
  await shown.leave();

  localStorage.clear();
  uncertain(`rate:${digest}:t-tap`, { stars: 2 });
  answers["GET /api/dashboard"] = () => Response.json({ ...account("2026-12-28T10:00:00Z", false), trips: [ride("t-tap")] });
  answers["POST /api/trips/t-tap/rate"] = () => Response.json({ rated: true });
  shown = await render(h(BookingsContext.Provider, { value: context(), children: h(TripEndedSheet, { trip: ride("t-tap"), onClose() {} }) }));
  await settle(20);
  await press("Vérifier", 20);
  await press([...document.querySelectorAll("[role=radio]")][3]);
  await press("Envoyer", 20);
  assert.equal(sentBy("POST", "/api/trips/t-tap/rate")().length, 0);
  await settle(850);
  await press("Envoyer", 20);
  assert.deepEqual(calls.at(-1)!.body, { bikeNumber: 1234, ...starVote(4) });
  await shown.leave();

  localStorage.clear();
  uncertain(`invite:${digest}`, { cost: 50, balance: 500, sentAt: Date.now() - 20 * 60_000 }, 19 * 60_000);
  answers["GET /api/account/rewards"] = () => Response.json({ movements: [], complete: true });
  answers["POST /api/account/promocode"] = () => Response.json({ ...outcome(), promoCode: "NEW" });
  shown = await render(h(InviteFriend, { cost: 50, balance: 500, account: ACCOUNT, onChanged() {} }));
  await settle(20);
  await press("Obtenir une invitation");
  await checkThenTapTwice("Vérifier mes points", "Je n’ai pas été débité, réessayer", sentBy("POST", "/api/account/promocode"));
});

test("an invitation is never bought again at another price than the one checked", async () => {
  uncertain(`invite:${digest}`, { cost: 50, balance: 500, sentAt: Date.now() - 20 * 60_000 }, 19 * 60_000);
  answers["GET /api/account/rewards"] = () => Response.json({ movements: [], complete: true });
  shown = await render(h(InviteFriend, { cost: 80, balance: 500, account: ACCOUNT, onChanged() {} }));
  await settle(20);
  await press("Obtenir une invitation");
  await press("Vérifier mes points", 20);
  await settle(850);
  await press("Je n’ai pas été débité, réessayer", 20);
  assert.equal(sentTo("/api/account/promocode").length, 0);
  assert.match(pageText(), /80 points sont débités/);
  await press("Confirmer", 20);
  assert.equal(sentTo("/api/account/promocode").length, 0, "the second tap was meant for the old price");
  answers["POST /api/account/promocode"] = () => Response.json({ ...outcome(), promoCode: "NEW" });
  await settle(850);
  await press("Confirmer", 20);
  assert.deepEqual(sentTo("/api/account/promocode"), [{ expectedCost: 80 }]);
});

test("the stars are chosen with the arrows, and the vote sent is the one shown", async () => {
  answers["POST /api/trips/t-arrow/rate"] = () => Response.json({ rated: true });
  shown = await render(h(BookingsContext.Provider, { value: context(), children: h(TripEndedSheet, { trip: ride("t-arrow"), onClose() {} }) }));
  await settle(20);
  const stars = [...document.querySelectorAll<HTMLElement>("[role=radio]")];
  const checked = () => stars.map((star) => star.getAttribute("aria-checked") === "true").indexOf(true) + 1;
  assert.deepEqual(stars.map((star) => star.tabIndex), [0, -1, -1, -1, -1]);
  await press(stars[1]);
  await act(() => { stars[1].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
  assert.equal(checked(), 3);
  assert.ok(document.activeElement === stars[2]);
  await press("Envoyer", 20);
  assert.deepEqual(calls.at(-1)!.body, { bikeNumber: 1234, ...starVote(3) });
});

function open() {
  answers["GET /api/stations"] ??= () => Response.json({ updatedAt: new Date().toISOString(), stations: [station] });
  answers["GET /api/bookings"] ??= () => Response.json([]);
  answers["GET /api/trips/current"] ??= () => Response.json({ ongoing: [], latest: null, recent: [] });
  return render(h(Companion, { start: "session" }));
}

test("the page announces the last ride, names the account in every later reading, and « Actualiser » reads it all again", async () => {
  location.hash = "";
  answers["GET /api/dashboard"] = () => Response.json({ ...account(new Date().toISOString(), false), trips: [ride("t-last")] });
  shown = await open();
  await settle(50);
  assert.match(dialogs()[0].textContent!, /Trajet terminé/);
  await press("Plus tard");
  assert.equal(dialogs().length, 0);
  const before = calls.length;
  await press("Actualiser mon compte", 50);
  const again = calls.slice(before);
  for (const url of ["/api/dashboard", "/api/stations"]) assert.equal(again.filter((call) => call.url.startsWith(url)).length, 1, url);
  assert.equal(again.find((call) => call.url === "/api/dashboard")!.account, digest);
});

test("a renewal Vélo’v accepted stays shown, even when an older reading arrives after it and the next one fails", async () => {
  location.hash = "account";
  let release = () => {};
  const reads: (() => Response | Promise<Response>)[] = [
    () => Response.json(account(new Date().toISOString(), false)),
    () => new Promise<Response>((resolve) => { release = () => resolve(Response.json(account(new Date().toISOString(), false))); }),
    () => Response.json({ error: "Indisponible", code: "unavailable" }, { status: 503 })
  ];
  answers["GET /api/dashboard"] = () => (reads.length > 1 ? reads.shift()! : reads[0])();
  answers["PATCH /api/account/auto-renewal"] = () => Response.json({ ...outcome(), autoRenewal: true, autoRenewalAllowed: true, verified: true });
  shown = await open();
  await settle(50);
  const toggle = () => document.querySelector(".renewal-setting [role=switch]")!.getAttribute("aria-checked");
  await press("Actualiser mon compte");
  await press("Renouvellement automatique");
  await press("Confirmer", 20);
  assert.equal(toggle(), "true");
  release();
  await settle(50);
  assert.equal(toggle(), "true");
  assert.equal(dialogs().length, 0);
  location.hash = "";
});

test("the question about the renewal stays while it is sent, and a check hands over the value it found", async () => {
  let release = () => {};
  answers["PATCH /api/account/auto-renewal"] = () => new Promise<Response>((resolve) => { release = () => resolve(Response.json(outcome({ ok: false, httpStatus: 0, code: "network", message: "Vélo’v ne répond pas." }))); });
  answers["GET /api/dashboard"] = () => Response.json(account("2026-12-28T10:03:00Z", true));
  const changes: unknown[] = [];
  const view = (value: boolean) => h(AccountPage, { data: account("2026-12-28T10:00:00Z", value), onSaved() {}, onRenewal: (...change: unknown[]) => { changes.push(change); } });
  shown = await render(view(false));
  await settle(20);
  await press("Renouvellement automatique");
  await press("Confirmer", 20);
  await shown.show(view(true));
  assert.equal(dialogs().length, 1, "a reading never hides an action being sent");
  await shown.show(view(false));
  release();
  await settle(50);
  if (button("Vérifier")) await press("Vérifier", 50);
  assert.deepEqual(changes, [[true, true]]);
  assert.equal(dialogs().length, 0);
});

test("an accepted renewal reads the account again", async () => {
  location.hash = "account";
  answers["GET /api/dashboard"] = () => Response.json(account(new Date().toISOString(), false));
  answers["PATCH /api/account/auto-renewal"] = () => Response.json({ ...outcome(), autoRenewal: true, autoRenewalAllowed: true, verified: true });
  shown = await open();
  await settle(50);
  await press("Renouvellement automatique");
  await press("Confirmer", 50);
  assert.deepEqual(calls.filter((call) => call.url === "/api/dashboard" || call.method === "PATCH").map((call) => call.method), ["GET", "PATCH", "GET"]);
  location.hash = "";
});

test("the ride on screen stays when a refresh cannot read it", async () => {
  location.hash = "";
  const going = ride("t-going", { status: "STARTED", endedAt: null });
  const reads = [{ ongoing: [going] }, { ongoing: null, warnings: ["Vos trajets en cours sont momentanément indisponibles."] }];
  answers["GET /api/dashboard"] = () => Response.json({ ...account(new Date().toISOString(), false), ...(reads.length > 1 ? reads.shift() : reads[0]) });
  shown = await open();
  await settle(50);
  assert.match(pageText(), /Trajet en cours/);
  await press("Actualiser mon compte", 50);
  assert.match(pageText(), /Certaines informations sont indisponibles/);
  assert.match(pageText(), /Trajet en cours/);
});

test("a cancelled ride leaves the banner without a « Trajet terminé » sheet", async () => {
  location.hash = "";
  const realNow = Date.now;
  try {
    for (const [status, sheets] of [["REVERSED", 0], ["FINISHED", 1]] as const) {
      let later = 0;
      Date.now = () => realNow() + later;
      const id = `t-${status}`;
      answers["GET /api/dashboard"] = () => Response.json({ ...account(new Date().toISOString(), false), ...(later ? { trips: [ride(id, { status })] } : { ongoing: [ride(id, { status: "STARTED", endedAt: null })] }) });
      shown = await open();
      await settle(50);
      assert.match(pageText(), /Trajet en cours/);
      for (const minutes of [3, 6]) {
        later = minutes * 60_000;
        await act(() => { document.dispatchEvent(new Event("visibilitychange")); });
        await settle(50);
      }
      assert.doesNotMatch(pageText(), /Trajet en cours/);
      assert.equal(dialogs().length, sheets, status);
      await shown.leave();
      shown = null;
    }
  } finally { Date.now = realNow; }
});

test("a second tap on « Réessayer » never confirms the unlock that takes its place", async () => {
  let readable = false;
  answers["GET /api/account/invitation"] = () => readable ? Response.json({ riding: true, ready: true, ticket: true, cost: 50, balance: 500 }) : Response.json({ error: "Indisponible", code: "unavailable" }, { status: 503 });
  await secondBike();
  assert.match(pageText(), /Vos invitations n’ont pas pu être lues/);
  readable = true;
  await press("Réessayer", 30);
  await press("Confirmer", 30);
  assert.equal(sentTo("/api/unlock").length, 0);
});

test("the list of bikes cannot be refreshed while it loads for the first time", async () => {
  let release = () => {};
  answers["GET /api/stations/2002/bikes"] = () => new Promise<Response>((resolve) => { release = () => resolve(Response.json([bike])); });
  shown = await render(h(BookingsContext.Provider, { value: context(), children: h(StationBikes, { station, onClose() {} }) }));
  assert.equal(button("Actualiser les vélos")!.disabled, true);
  assert.match(firstMarkup(h(StationBikes, { station, onClose() {} })), /<button[^>]*disabled=""[^>]*aria-label="Actualiser les vélos"|<button[^>]*aria-label="Actualiser les vélos"[^>]*disabled=""/, "disabled from the very first render, or the dialog gives it the focus and loses it");
  release();
  await settle(20);
  assert.equal(button("Actualiser les vélos")!.disabled, false);
});

test("a question that replaces the focused button takes the focus, and never steals it from anything else", async () => {
  await secondBikeless();
  const start = button("Réserver")!;
  start.focus();
  await press(start);
  assert.ok(document.activeElement === document.querySelector(".bike-action-question"));
  assert.match(document.activeElement!.textContent!, /Réserver ce vélo/);
  await shown!.leave();
  await secondBikeless();
  const field = document.body.appendChild(document.createElement("input"));
  field.focus();
  await press("Réserver");
  assert.ok(document.activeElement === field);
  field.remove();
});

async function secondBikeless() {
  shown = await render(h(BookingsContext.Provider, { value: context(), children: h(BikeActions, { place, onDone() {} }) }));
  await settle(20);
}
