import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, mock, test } from "node:test";
import { releaseUntil, rideAfter, rideOver } from "../lib/bike-action.ts";
import { assessBikes } from "../lib/bike-score.ts";
import { type Trip, bikeSchema, stationTitle } from "../lib/models.ts";
import { STALE_AFTER, isStale } from "../lib/refresh-gate.ts";
import { createToaster, favoriteSaved, favoriteUnsure } from "../lib/toast.ts";

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

test("a confirmation toast carries its own tone and still closes after five seconds", () => {
  const toaster = createToaster();
  toaster.show("Réessayez.");
  assert.equal(toaster.current()?.tone, "error");
  toaster.confirm(favoriteSaved("Bellecour", true));
  assert.deepEqual([toaster.current()?.tone, toaster.current()?.message], ["done", "La station Bellecour a été ajoutée à vos favoris."]);
  mock.timers.tick(5_000);
  assert.equal(toaster.current(), null);
  assert.equal(favoriteSaved("Bellecour", false), "La station Bellecour a été retirée de vos favoris.");
});

test("stations are read again on return when they are more than a minute old or were never read", () => {
  assert.equal(isStale(null, false, 1_000_000), false, "the first read is still on its way");
  assert.equal(isStale(null, true, 1_000_000), true, "the first read failed");
  assert.equal(isStale(1_000_000, false, 1_000_000 + STALE_AFTER), false);
  assert.equal(isStale(1_000_000, false, 1_000_001 + STALE_AFTER), true);
  assert.match(source("components/use-stations.ts"), /else \{ failed\.current = true; setResource\(\{ kind: "error"/);
  assert.match(source("components/use-stations.ts"), /visibilityState === "visible" && isStale\(loadedAt\.current, failed\.current\)\) reload\(\)/);
});

test("a station title drops the district prefix", () => {
  assert.equal(stationTitle("LYON 2 - BELLECOUR"), "Bellecour");
  assert.equal(stationTitle("Saxe - Gambetta"), "Saxe - Gambetta");
});

test("a bike to avoid says why, in a sentence, in the list and on its sheet", () => {
  const now = Date.parse("2026-10-12T08:00:00Z");
  const bike = bikeSchema.parse({ number: 12345, type: "electrical", standNumber: 4, status: "AVAILABLE", statusLabel: null, isReserved: false, rating: null, batteryPercent: 12, frameId: null, lastTripAt: "2026-10-08T08:00:00Z", lastControlAt: null, nextCheckAt: null, lastSignalAt: null, nextReviewAt: null });
  const [item] = assessBikes([bike], now);
  assert.equal(item.verdict, "avoid");
  assert.deepEqual(item.reasons, ["La batterie est faible (12\u00a0%)", "Ce vélo n’a pas été utilisé depuis 4\u00a0jours"]);
  const drawer = source("components/station-bikes.tsx");
  assert.match(drawer, /className="bike-warning">[^\n]*\{item\.reasons\[0\]\}/);
  assert.match(drawer, /<strong>À éviter<\/strong>\{item\.reasons\.map/);
  assert.doesNotMatch(source("app/globals.css"), /bike-row-avoid/);
});

test("a favourite is saved in one tap, and asks only when the result is unknown", () => {
  const actions = source("components/account-actions.tsx");
  assert.match(actions, /else if \(outcome\.ok\) saved\(\);\n\s+else if \(isUncertain\(outcome\)\) \{ if \(star\.current\?\.offsetParent && !topModal\(\)\) setAsking\(true\); else toaster\.show\(favoriteUnsure\(station\.name, next\)\); \}/, "only over the card of its own station");
  assert.match(source("components/dashboard.tsx"), /<FavoriteButton key=\{station\.id\}/);
  assert.equal(favoriteUnsure("Bellecour", true), "Vélo’v ne répond pas. La station Bellecour a peut-\u2060être été ajoutée à vos favoris. Touchez son étoile pour vérifier.");
  assert.equal(favoriteUnsure("Bellecour", false), "Vélo’v ne répond pas. La station Bellecour a peut-\u2060être été retirée de vos favoris. Touchez son étoile pour vérifier.");
  assert.match(actions, /if \(operation\) \{ setAsking\(true\); return; \}/, "a held result is never sent again by the star");
});

test("an account failure keeps the public stations on screen, without any account feature", () => {
  const companion = source("components/companion.tsx");
  assert.match(companion, /page && mapPages\.has\(page\) \? \(\n\s+<BookingsContext\.Provider value=\{null\}>[\s\S]*?layout="banner"[\s\S]*?account=\{null\} onFavorite=\{null\}\/>/);
  assert.match(source("components/dashboard.tsx"), /\{!onFavorite \? null : account \?/);
});

test("the ongoing trip follows every page and leads to the free stands", () => {
  const companion = source("components/companion.tsx");
  assert.match(companion, /\{data && trips\.map\(\(trip\) => \(\n\s+<OngoingBanner key=\{trip\.id\} trip=\{trip\} several=\{trips\.length > 1\} onFindStand=\{\(\) => \{ setStationWanted\(null\); setStandsAsked\(\(asked\) => asked \+ 1\); navigate\("stations"\); \}\}>/);
  assert.match(source("components/dashboard.tsx"), /const \[answered, setAnswered\] = useState\(0\);\n\s+if \(standsAsked !== answered\) \{ setAnswered\(standsAsked\); setFilter\("stands"\);/, "a request made before the page is first shown still filters it");
  assert.match(companion, /function connected\(\) \{[^}]*setStandsAsked\(0\);/, "a request answered before a new login never filters the page again");
  assert.doesNotMatch(source("components/dashboard.tsx"), /<OngoingBanner/);
});

test("the countdown follows a clear answer only and starts at the send: a trip found by the check means the bike is already out", () => {
  const bike = source("components/bike-actions.tsx");
  assert.match(bike, /const until = sentAt === null \? null : releaseUntil\(sentAt, left\);\n\s+if \(until\) account\?\.released\(\{ place, until \}\);\n\s+else toaster\.confirm\(rideMessage\(place\.bikeNumber, tripId\)\);/);
  assert.match(bike, /if \(settled\?\.kind === "done"\) finished\(action, \{ left: true, tripId \}, null\);/);
  assert.match(bike, /confirmed: async \(answer\) => \{ if \(action === "unlock"\) ride = await rideAfter\([^\n]*place\.bikeNumber, sentAt, \(\) => accountJson\("\/api\/trips\/current\?history=1"/, "read before the unlock lets go of the page");
  assert.match(bike, /if \(!stamp\.live\(\)\) return;[^]*if \(outcome\.ok\) \{ finished\(action, ride, sentAt\); return; \}/);
  assert.match(bike, /const sentAt = Date\.now\(\);\n\s+let ride: Ride = \{ left: false, tripId: null \};\n\s+const outcome = await runOnce\(/);
});

test("a clear answer read after the 60 seconds says that the delay has passed, unless Vélo’v lists the trip", () => {
  const sent = Date.parse("2026-10-29T12:00:00Z");
  const end = "2026-10-29T12:01:00.000Z";
  assert.equal(releaseUntil(sent, false, sent + 12_000), end);
  assert.equal(releaseUntil(sent, true, sent + 59_000), end, "a trip listed in time still has the bike to take out");
  assert.equal(releaseUntil(sent, false, sent + 61_000), end, "nothing proves that the bike left the dock");
  assert.equal(releaseUntil(sent, true, sent + 60_000), null, "the bike has left the dock");
  assert.match(source("components/bike-actions.tsx"), /left \? "Le vélo est déverrouillé" : "Le délai est dépassé"/);
});

test("an answer read too late reads the trips again before it says that the delay has passed", async () => {
  const sent = Date.parse("2026-10-29T12:00:00Z");
  const trip = (id: string, bikeNumber: number, more: Partial<Trip> = {}) => ({ id, bikeNumber, startedAt: "2026-10-29T12:00:20Z", endedAt: null, ...more }) as Trip;
  const late = () => sent + 240_000;
  const read = (ongoing: Trip[] | null, latest: Trip | null = null) => async () => ({ ongoing, latest });
  const unread = async () => { throw new Error("read"); };
  assert.deepEqual(await rideAfter([trip("t-1", 20449)], 20449, sent, unread, late), { left: true, tripId: "t-1" });
  assert.deepEqual(await rideAfter([], 20449, sent, read([trip("t-1", 20449)]), () => sent + 59_000), { left: false, tripId: null }, "in time, the countdown opens at once, without another reading");
  assert.deepEqual(await rideAfter([], 20449, sent, read([trip("t-1", 20449)]), () => sent + 60_000), { left: true, tripId: "t-1" }, "asked again as soon as the minute is over");
  assert.deepEqual(await rideAfter([], 20449, sent, read([trip("t-1", 20449)]), late), { left: true, tripId: "t-1" }, "the list came with the answer, before the bike left");
  assert.deepEqual(await rideAfter([], 20449, sent, read([], trip("t-1", 20449, { endedAt: "2026-10-29T12:03:00Z" })), late), { left: true, tripId: null }, "the ride is already over");
  assert.deepEqual(await rideAfter([], 20449, sent, read([], trip("t-0", 20449, { startedAt: "2026-10-29T11:56:00Z", endedAt: "2026-10-29T11:59:00Z" })), late), { left: false, tripId: null }, "a ride that ended before the unlock proves nothing");
  assert.deepEqual(await rideAfter([], 20449, sent, unread, late), { left: false, tripId: null });
  assert.deepEqual(await rideAfter([trip("t-9", 11111)], 20449, sent, read([trip("t-9", 11111)]), late), { left: false, tripId: null }, "the trip of another bike proves nothing");
});

test("« Le délai est dépassé » never stays over a trip that has started", () => {
  assert.match(source("components/bike-actions.tsx"), /const gone = riding && !left;\n\s+useEffect\(\(\) => \{ if \(gone\) onClose\(\); \}, \[gone, onClose\]\);/);
  assert.match(source("components/companion.tsx"), /riding=\{state\.kind === "ready" && Boolean\(state\.data\.ongoing\?\.some\(\(trip\) => trip\.bikeNumber === null \|\| trip\.bikeNumber === released\.place\.bikeNumber\)\)\}/);
});

test("the unlock window closes once the ride it announced is over", () => {
  const release = { place: { bikeNumber: 20449 }, until: "2026-10-29T12:01:00.000Z" };
  const trip = (bikeNumber: number, endedAt: string | null) => ({ id: "t-1", bikeNumber, startedAt: "2026-10-29T11:50:00Z", endedAt }) as Trip;
  assert.equal(rideOver(release, trip(20449, "2026-10-29T12:15:00Z")), true);
  assert.equal(rideOver(release, trip(20449, "2026-10-29T12:00:30Z")), true, "over within the minute");
  assert.equal(rideOver(release, trip(20449, "2026-10-29T11:59:50Z")), false, "the ride before this unlock");
  assert.equal(rideOver(release, trip(11111, "2026-10-29T12:15:00Z")), false);
  assert.equal(rideOver(release, trip(20449, null)), false);
  assert.equal(rideOver(release, null), false);
  assert.match(source("components/companion.tsx"), /docked: \(tripId, latest\) => \{\n\s+setReleased\(\(current\) => current && rideOver\(current, latest\) \? null : current\);/);
});

test("a refused unlock from the booking banner leads to the station of the booking, where the other bikes are", () => {
  const companion = source("components/companion.tsx");
  assert.match(source("components/bike-actions.tsx"), /initial="unlock" dialog onDone=\{onClose\} onOther=\{onOther\}\/>/);
  assert.match(companion, /<UnlockModal booking=\{unlocking\} onClose=\{\(\) => setUnlocking\(null\)\} onOther=\{\(\) => findBike\(unlocking\.stationNumber\)\}\/>/);
  assert.match(companion, /function findBike\(stationNumber: number\) \{\n\s+setUnlocking\(null\);\n\s+setStationWanted\(stationNumber\);\n\s+navigate\("stations"\);/);
  assert.equal(companion.match(/stationWanted=\{page === "stations" \? stationWanted : null\} onWantedDone=\{wantedDone\}/g)?.length, 2, "with or without the account");
  assert.match(companion, /if \(pageFromHash\(\) !== "stations"\) setStationWanted\(null\);/, "a request that waits for the stations ends when the page is left");
  assert.match(source("components/dashboard.tsx"), /onChange=\{\(event\) => \{ onWantedDone\?\.\(\); setQuery\(event\.target\.value\);/, "or when a station is searched instead");
  assert.match(source("components/dashboard.tsx"), /function changeFilter\(next: StationFilter\) \{\n\s+onWantedDone\?\.\(\);/, "or another filter chosen");
  assert.match(companion, /function connected\(\) \{[^}]*setStationWanted\(null\);/, "and at a new login");
  assert.match(source("components/dashboard.tsx"), /if \(stationWanted === null \|\| !stations\.length\) return;\n\s+setFilter\("all"\);\n\s+setQuery\(""\);\n\s+setSelected\(stations\.find\(\(station\) => station\.number === stationWanted\)\?\.id \?\? null\);\n\s+setRecentred\(\(count\) => count \+ 1\);\n\s+onWantedDone\?\.\(\);/);
  assert.match(source("components/dashboard.tsx"), /<StationMap [^\n]*recentred=\{recentred\}/);
  assert.match(source("components/station-map.tsx"), /duration: 0\.5 \}\);\n  \}, \[selected, recentred\]\);/, "a station already chosen is centred again");
  assert.match(source("components/station-map.tsx"), /if \(element\.current\?\.clientWidth\) instance\.invalidateSize\(\);\n\s+const size = instance\.getSize\(\);/, "a map that was hidden until now centres the station with its new size");
});

test("each page has its own title and a link that skips the navigation", () => {
  const companion = source("components/companion.tsx");
  assert.match(companion, /<title>\{page \? `\$\{label\} \| Vélo’v\+` : "Vélo’v\+"\}<\/title>/);
  assert.doesNotMatch(source("app/layout.tsx"), /title:/, "a global title would come first in the head and win");
  for (const file of ["companion", "guest"]) {
    const page = source(`components/${file}.tsx`);
    assert.match(page, /<SkipLink\/>/, file);
    assert.match(page, /<main id="main-content" className="main-content" tabIndex=\{-1\}>/, file);
  }
  assert.match(source("components/ui.tsx"), /event\.preventDefault\(\); document\.getElementById\("main-content"\)\?\.focus\(\);/);
});

test("the login fields keep a visible label once filled", () => {
  const login = source("components/login.tsx");
  for (const label of ["Adresse e-mail", "Code secret"]) assert.match(login, new RegExp(`<label className="field"><span>${label}</span>`));
  assert.doesNotMatch(login, /placeholder=|6 chiffres|indépendante/);
});

test("on a phone the sign-out button sits beside refresh, and the account page no longer has one", () => {
  const companion = source("components/companion.tsx");
  assert.match(companion, /title="Actualiser"[\s\S]{0,400}className="icon-button header-logout" title="Se déconnecter" aria-label="Se déconnecter"/);
  assert.match(source("app/globals.css"), /@media \(min-width: 901px\) \{ \.header-logout \{ display: none; \} \}/);
  assert.doesNotMatch(source("components/dashboard.tsx"), /déconnecter/i);
});

test("the keyboard always shows where it is, and a click does not", () => {
  const css = source("app/globals.css");
  assert.match(css, /\*:focus \{ outline: none; \}\n\*:focus-visible \{ outline: 2px solid var\(--ink\);/);
  assert.match(css, /\.booking-banner \*:focus-visible \{ outline-color: var\(--white\); \}/);
});

test("the selected pin differs from the others, and the map background steps back", () => {
  const css = source("app/globals.css");
  assert.deepEqual([...css.matchAll(/\.station-pin-selected \{[^}]*background: ([^;]+);/g)].map((found) => found[1]), ["var(--ink)"]);
  assert.match(css, /\.leaflet-tile-pane \{ filter: saturate\(\.35\)/);
});

test("statistics keep red for the data: neutral cards, three distinct donut tones, no empty band above a chart", () => {
  const css = source("app/globals.css");
  assert.match(css, /\.summary-card\.stat-card \{ min-height: 164px; background: var\(--mist\); \}/);
  assert.match(css, /\.donut-part \{ fill: none; stroke: var\(--ink\);/);
  assert.match(css, /\.donut-part\.is-electrical \{ stroke: var\(--red\); \}/);
  assert.doesNotMatch(source("components/stats.tsx"), /TIP_BAND/);
});
