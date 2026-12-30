import assert from "node:assert/strict";
import { test } from "node:test";
import type { Station } from "../lib/models.ts";
import { NONE_OPEN, answerLocation, chosenStation, locateMessage, nearestSupplied, openedStation, pinCount, pinLabel, pinMetric, pinnedStations, selectionUnder } from "../lib/station-filter.ts";
import { readFileSync } from "node:fs";

const here = { lat: 45.7566, lon: 4.8318 };
function station(number: number, metresNorth: number, supply: Partial<Station> = {}): Station {
  return { id: String(number), number, name: `Station ${number}`, address: "", lat: here.lat + metresNorth / 111_320, lon: here.lon, mechanical: 0, electrical: 0, stands: 0, open: true, ...supply };
}
const numbers = (stations: Station[]) => stations.map((item) => item.number);

test("locate skips a nearer station that has no bike", () => {
  const stations = [station(1, 50, { stands: 20 }), station(2, 300, { mechanical: 3 }), station(3, 600, { electrical: 1 })];
  assert.deepEqual(numbers(nearestSupplied(stations, here, "all", new Set())), [2, 3]);
});

test("locate with the Places filter picks the nearest station with a free place, even without bikes", () => {
  const stations = [station(1, 50, { stands: 20 }), station(2, 300, { mechanical: 3 }), station(3, 600, { mechanical: 2, stands: 1 })];
  assert.deepEqual(numbers(nearestSupplied(stations, here, "stands", new Set())), [1, 3]);
});

test("locate ignores closed stations and stations outside the filter", () => {
  const stations = [station(1, 50, { mechanical: 4, open: false }), station(2, 100, { mechanical: 4 }), station(3, 200, { electrical: 2 }), station(4, 400, { mechanical: 1 })];
  assert.deepEqual(numbers(nearestSupplied(stations, here, "electrical", new Set())), [3]);
  assert.deepEqual(numbers(nearestSupplied(stations, here, "favorites", new Set([4, 1]))), [4]);
});

test("locate keeps the three nearest supplied stations and finds none when nothing has supply", () => {
  const stations = [5, 4, 3, 2, 1].map((index) => station(index, index * 100, { mechanical: 1 }));
  assert.deepEqual(numbers(nearestSupplied(stations, here, "available", new Set())), [1, 2, 3]);
  assert.deepEqual(nearestSupplied([station(1, 50, { stands: 3 })], here, "all", new Set()), []);
});

test("« Autour de moi » before the stations arrive says they are loading or unavailable, not that none matches", () => {
  assert.equal(locateMessage({ kind: "loading" }, 0), "Les stations sont en cours de chargement. Réessayez dans un instant.");
  assert.equal(locateMessage({ kind: "error" }, 0), "Les stations sont momentanément indisponibles.");
  assert.equal(locateMessage({ kind: "ready" }, 0), "Aucune station ouverte ne correspond à ce filtre.");
  assert.equal(locateMessage({ kind: "ready" }, 2), null);
});

test("a pin shows the number its filter is about, and says so", () => {
  const shown = station(1, 0, { mechanical: 6, electrical: 1, stands: 12 });
  assert.deepEqual((["all", "favorites", "available", "electrical", "stands"] as const).map((filter) => pinCount(shown, pinMetric(filter))), [7, 7, 7, 1, 12]);
  assert.equal(pinLabel(shown, "bikes"), "Station 1, 7\u00a0vélos");
  assert.equal(pinLabel(shown, "electrical"), "Station 1, 1\u00a0vélo électrique");
  assert.equal(pinLabel(shown, "stands"), "Station 1, 12\u00a0places libres");
  assert.match(readFileSync("components/dashboard.tsx", "utf8"), /metric=\{pinMetric\(filter\)\}/);
});

test("hundreds of pins stay out of the keyboard order, and the zoom buttons speak French", () => {
  const map = readFileSync("components/station-map.tsx", "utf8");
  assert.match(map, /title: pinLabel\(pin\.station, kind\.current\), keyboard: false/);
  assert.match(map, /zoomInTitle: "Zoomer", zoomOutTitle: "Dézoomer"/);
});

test("a station read again without bikes keeps its card, its pin and its list under the « Vélos disponibles » filter", () => {
  const opened = station(1, 50, { mechanical: 2 });
  const emptied = [station(1, 50), station(2, 300, { mechanical: 3 }), station(2002, 600, { mechanical: 3 })];
  const visible = emptied.slice(1);
  for (const always of [false, true]) assert.equal(chosenStation(emptied, visible, "1", always), emptied[0]);
  assert.deepEqual(numbers(pinnedStations(visible, emptied[0])), [2, 2002, 1]);
  assert.equal(pinnedStations(visible, visible[0]), visible);
  assert.equal(openedStation(emptied, opened), emptied[0], "with its new counts");
  assert.equal(openedStation(visible, opened), opened, "even when Vélo’v no longer lists it");
  assert.equal(openedStation(emptied, null), null);
});

test("without a chosen station, the desktop panel shows Bellecour and the phone shows no card", () => {
  const stations = [station(1, 50), station(2002, 600)];
  assert.equal(chosenStation(stations, stations, null, true)?.number, 2002);
  assert.equal(chosenStation(stations, stations.slice(0, 1), null, true)?.number, 1);
  assert.equal(chosenStation(stations, stations, null, false), undefined);
});

test("only a change of filter drops a station that no longer matches", () => {
  const stations = [station(1, 50, { mechanical: 2 }), station(2, 300, { stands: 3 })];
  assert.equal(selectionUnder("available", stations, "1", new Set()), "1");
  assert.equal(selectionUnder("available", stations, "2", new Set()), null);
  assert.equal(selectionUnder("favorites", stations, "2", new Set([2])), "2");
  assert.equal(selectionUnder("all", stations, null, new Set()), null);
  const page = readFileSync("components/dashboard.tsx", "utf8");
  assert.match(page, /const chosen = chosenStation\(stations, visible, selected, !phone\);/);
  assert.match(page, /onChange=\{changeFilter\}/);
  assert.match(page, /onClick=\{\(\) => changeFilter\("all"\)\}>Toutes les stations/);
});

test("the bikes shown stay those of the station that was opened, whatever becomes of the selection", () => {
  const page = readFileSync("components/dashboard.tsx", "utf8");
  assert.equal(page.match(/\{bikesAt \? <StationBikes key=\{bikesAt\.id\} station=\{bikesAt\} onClose=\{\(\) => setOpened\(null\)\}\/> : null\}/g)?.length, 2);
  assert.match(page, /const bikesAt = openedStation\(stations, opened\);/);
  assert.equal(page.match(/onClick=\{\(\) => openBikes\(chosen\)\}>Voir les vélos/g)?.length, 2);
  assert.equal(page.match(/<StationTitle [^\n]*onPress=\{\(\) => setSelected\(chosen\.id\)\}/g)?.length, 2, "a star pressed on the station shown by default keeps it too");
  assert.match(readFileSync("components/account-actions.tsx", "utf8"), /onClick=\{\(\) => \{ onPress\(\); void toggle\(\); \}\}/);
});

test("a location that arrives under an open window changes neither the station nor the map, and says nothing", () => {
  const stations = [station(1, 50, { mechanical: 2 }), station(2, 300, { mechanical: 1 })];
  const now = { resource: { kind: "ready", data: { stations } } as const, query: "", selected: null as string | null, openings: 3, filter: "all" as const, favorites: new Set<number>(), covered: false };
  assert.deepEqual(answerLocation(here, { query: "", openings: 3 }, now), { supplied: stations, message: null });
  assert.equal(answerLocation(here, { query: "", openings: 3 }, { ...now, covered: true }), null);
  assert.equal(answerLocation(here, { query: "", openings: 3 }, { ...now, resource: { kind: "loading" }, covered: true }), null);
  assert.deepEqual(answerLocation(here, { query: "", openings: 3 }, { ...now, resource: { kind: "loading" } }), { supplied: [], message: "Les stations sont en cours de chargement. Réessayez dans un instant." });
  const page = readFileSync("components/dashboard.tsx", "utf8");
  assert.match(page, /setPosition\(here\);\n\s*setLocating\(false\);\n\s*const answer = answerLocation\(here, asked, \{ \.\.\.latest\.current, openings: openings\.current, covered: topModal\(\) !== null \}\);\n\s*if \(!answer\) return;/);
  assert.match(page, /latest\.current = \{ resource, query, selected, filter, favorites \};/, "the search, filter and favourites of now, not those of the tap");
});

test("a location never replaces a station opened after « Autour de moi »", () => {
  const stations = [station(1, 50, { mechanical: 2 }), station(2, 300, { mechanical: 1 })];
  const now = { resource: { kind: "ready", data: { stations } } as const, query: "", selected: null as string | null, openings: 3, filter: "all" as const, favorites: new Set<number>(), covered: false };
  const nearest = { supplied: stations, message: null };
  assert.equal(answerLocation(here, { query: "", openings: 3 }, { ...now, selected: "2", openings: 4 }), null, "found by a search, whose text is gone once the station is chosen");
  assert.deepEqual(answerLocation(here, { query: "", openings: 3 }, { ...now, selected: "2" }), nearest, "the station that was already there gives way");
  assert.deepEqual(answerLocation(here, { query: "", openings: 3 }, { ...now, openings: 5 }), nearest, "so does a card opened and closed since");
  const page = readFileSync("components/dashboard.tsx", "utf8");
  assert.match(page, /function choose\(id: string\) \{\n\s*openings\.current \+= 1;\n\s*setSelected\(id\);/, "counted even when it is the station already shown");
  assert.match(page, /useEffect\(\(\) => \{ if \(stationWanted !== null\) openings\.current \+= 1; \}, \[stationWanted\]\);/, "a station asked for counts from the moment it is asked, even if it shows up later");
  assert.equal(page.match(/openings\.current \+= 1/g)?.length, 2, "its star or its bikes do not open a station: « Autour de moi » still answers");
});

test("« Autour de moi » during a search shows the nearest station, unless something else was typed meanwhile", () => {
  const stations = [station(1, 50, { mechanical: 2 })];
  const now = { resource: { kind: "ready", data: { stations } } as const, query: "perrache", selected: null as string | null, openings: 3, filter: "all" as const, favorites: new Set<number>(), covered: false };
  assert.deepEqual(answerLocation(here, { query: "perrache", openings: 3 }, now), { supplied: stations, message: null });
  assert.equal(answerLocation(here, { query: "perrache", openings: 3 }, { ...now, query: "terreaux" }), null);
  assert.deepEqual(answerLocation(here, { query: "perrache", openings: 3 }, { ...now, query: "" }), { supplied: stations, message: null }, "clearing the search is not another search");
  const page = readFileSync("components/dashboard.tsx", "utf8");
  assert.match(page, /const asked = \{ query, openings: openings\.current \};\n\s*findPosition\([^\n]*located\(result\.coords, asked\)/, "the search and the openings of the tap");
  assert.match(page, /if \(answer\.supplied\.length\) openStation\(answer\.supplied\[0\]\.id\);/);
  assert.match(page, /function openStation\(id: string\) \{\n\s*landing\.current = true;\n\s*setQuery\(""\);\n\s*choose\(id\);/);
  assert.match(page, /<StationMap [^\n]*onSelect=\{openStation\}/, "a pin does the same");
  assert.match(page, /<FavoriteToggle favorite=\{favorite\} onClick=\{\(\) => \{ onPress\(\); onFavorite\(station\.number, !favorite\); \}\}\/>/, "without an account, the star keeps its station too");
  assert.match(page, /key=\{station\.id\} onClick=\{\(\) => openStation\(station\.id\)\}/);
});

test("a filter that only finds closed stations says that none is open", () => {
  assert.equal(locateMessage({ kind: "ready" }, 0), NONE_OPEN);
  assert.match(readFileSync("components/dashboard.tsx", "utf8"), /resource\.kind === "ready" && !visible\.some\(\(station\) => station\.open\) \? \([\s\S]{0,200}<span>\{NONE_OPEN\}<\/span>/);
});
