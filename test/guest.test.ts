import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FAVORITES_KEY, changeFavorite, guestCookie, readFavorites, safeStorage, saveFavorites, startMode, toggleFavorite } from "../lib/guest.ts";
import { dismissTrip, wasDismissed } from "../lib/trip-end.ts";
import { createForgetter } from "../lib/forget.ts";

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("guest mode opens only once the session cookies are gone, and a login waits for a forget still on its way", async () => {
  for (const [reply, gone] of [[new Response(null, { status: 200 }), true], [new Response(null, { status: 500 }), false], [new TypeError("offline"), false]] as const) {
    const forgetter = createForgetter(() => reply instanceof Response ? Promise.resolve(reply) : Promise.reject(reply));
    assert.equal(await forgetter.forget(), gone);
  }
  let answer: (response: Response) => void = () => {};
  const forgetter = createForgetter(() => new Promise<Response>((resolve) => { answer = resolve; }));
  const order: string[] = [];
  void forgetter.forget().then(() => order.push("forgotten"));
  const login = forgetter.settled().then(() => order.push("login"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(order, []);
  answer(new Response(null, { status: 200 }));
  await login;
  assert.deepEqual(order, ["forgotten", "login"]);
  const answers: ((response: Response) => void)[] = [];
  const overlapping = createForgetter(() => new Promise<Response>((resolve) => { answers.push(resolve); }));
  void overlapping.forget();
  const later = overlapping.forget();
  let loggedIn = false;
  const afterBoth = overlapping.settled().then(() => { loggedIn = true; });
  answers[1](new Response(null, { status: 200 }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(loggedIn, false, "a login waits for an earlier forget still on its way");
  answers[0](new Response(null, { status: 200 }));
  await afterBoth;
  assert.equal(await later, true);
  const form = source("components/login.tsx");
  const guest = /async function continueAsGuest\(\) \{[\s\S]*?\n  \}/.exec(form)?.[0] ?? "";
  const steps = ["if (busy) return;", "setBusy(\"guest\");", "if (await forgetting.forget()) { onGuest(); return; }", "setError(GUEST_FAILED);", "setBusy(null);"].map((step) => guest.indexOf(step));
  assert.ok(steps.every((at, index) => at >= 0 && (index === 0 || at > steps[index - 1])), "guest locks the login form until the forget answers");
  assert.match(form, /onSubmit=\{submit\}/);
  assert.match(form, /async function submit[^\n]*\n\s*event\.preventDefault\(\);\n\s*if \(busy\) return;/);
  assert.equal(form.match(/disabled=\{busy !== null\}/g)?.length, 4, "both fields and both buttons are disabled while a login or a guest switch waits");
  assert.match(form, /<Button type="submit" pending=\{busy === "login"\}/);
  assert.match(form, /pending=\{busy === "guest"\} disabled=\{busy !== null\} onClick=\{continueAsGuest\}/);
  assert.doesNotMatch(source("components/companion.tsx"), /forgetting\.forget\(\)\)|GUEST_FAILED/);
  assert.ok(form.indexOf("await forgetting.settled();") >= 0 && form.indexOf("await forgetting.settled();") < form.indexOf('fetch("/api/auth/login"'), "login waits for a pending forget");
});

test("guest mode reuses the signed-in layout and styles, with no rule of its own", () => {
  const guest = source("components/guest.tsx");
  assert.doesNotMatch(source("app/globals.css"), /\.guest-|bike-signin/);
  assert.match(guest, /<div className="app-layout">/);
  assert.match(guest, /<div className="page-slot"><StationsPage /);
  assert.match(source("components/station-bikes.tsx"), /if \(bike\.status !== "AVAILABLE"[^\n]*return null;\n\s*if \(!account\) return signIn \? \(\n\s*<section className="bike-action"/);
});

test("the signed-in loading skeleton sits in the page slot the phone map layout keys on", () => {
  assert.match(source("app/globals.css"), /\.app-main:has\(\.page-slot:not\(\[hidden\]\) > \.stations-page\)/);
  assert.match(source("components/companion.tsx"), /state\.kind === "loading" \? <div className="page-slot"><PageSkeleton\/><\/div>/);
});

function memoryStorage(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set(FAVORITES_KEY, initial);
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}

test("a session cookie wins over the guest flag", () => {
  assert.equal(startMode({ refresh: "token", guest: "1" }), "session");
  assert.equal(startMode({ refresh: "token" }), "session");
});

test("the guest flag opens guest mode only when set to 1", () => {
  assert.equal(startMode({ guest: "1" }), "guest");
  assert.equal(startMode({ guest: "" }), "signedOut");
  assert.equal(startMode({ guest: "yes" }), "signedOut");
  assert.equal(startMode({ refresh: "", guest: "1" }), "guest");
  assert.equal(startMode({}), "signedOut");
});

test("the guest cookie lasts a year when set and expires at once when cleared", () => {
  assert.equal(guestCookie(true, false), "vv_guest=1; Path=/; SameSite=Lax; Max-Age=31536000");
  assert.equal(guestCookie(false, false), "vv_guest=; Path=/; SameSite=Lax; Max-Age=0");
  assert.equal(guestCookie(true, true), "vv_guest=1; Path=/; SameSite=Lax; Max-Age=31536000; Secure");
});

test("favourites read as an empty list when storage is empty or holds garbage", () => {
  assert.deepEqual(readFavorites(memoryStorage()), []);
  for (const garbage of ["not json", "{\"a\":1}", "null", "42", "\"2002\""]) assert.deepEqual(readFavorites(memoryStorage(garbage)), [], garbage);
});

test("favourites keep valid station numbers once, in order", () => {
  assert.deepEqual(readFavorites(memoryStorage(JSON.stringify([2002, "7", 3.5, -1, 0, null, 2002, 10117, { number: 1 }]))), [2002, 10117]);
});

test("favourites never throw when storage itself fails", () => {
  const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } };
  assert.deepEqual(readFavorites(broken), []);
  assert.doesNotThrow(() => saveFavorites(broken, [2002]));
});

test("a browser that blocks site storage still opens the guest map: reading the storage itself may throw", () => {
  const blocked = safeStorage(() => { throw new DOMException("The operation is insecure.", "SecurityError"); });
  assert.equal(blocked, null);
  assert.deepEqual(readFavorites(blocked), []);
  assert.doesNotThrow(() => saveFavorites(blocked, [2002]));
  assert.doesNotThrow(() => dismissTrip(blocked, "trip-1"));
  assert.equal(wasDismissed(blocked, "trip-1"), false);
  for (const file of ["components/guest.tsx", "components/trip-sheet.tsx", "components/companion.tsx"]) assert.doesNotMatch(readFileSync(file, "utf8"), /\(window\.localStorage|\(localStorage,|, localStorage\)/, file);
});

test("saved favourites read back", () => {
  const storage = memoryStorage();
  saveFavorites(storage, [2002, 10117]);
  assert.deepEqual(readFavorites(storage), [2002, 10117]);
});

test("a favourite added in another tab survives a change made in this one", () => {
  const storage = memoryStorage();
  const shown = readFavorites(storage);
  changeFavorite(storage, shown, 2002, true);
  assert.deepEqual(changeFavorite(storage, shown, 10117, true), [2002, 10117]);
  assert.deepEqual(readFavorites(storage), [2002, 10117]);
  assert.deepEqual(changeFavorite(storage, [2002, 10117], 2002, false), [10117]);
  assert.deepEqual(changeFavorite(null, [2002], 10117, true), [2002, 10117], "without storage, the list on screen is kept");
});

test("toggling adds a station once and removes it", () => {
  assert.deepEqual(toggleFavorite([], 2002, true), [2002]);
  assert.deepEqual(toggleFavorite([2002], 2002, true), [2002]);
  assert.deepEqual(toggleFavorite([2002, 10117], 2002, false), [10117]);
  assert.deepEqual(toggleFavorite([10117], 2002, false), [10117]);
});
