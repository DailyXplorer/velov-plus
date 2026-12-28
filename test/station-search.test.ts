import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Station } from "../lib/models.ts";
import { nameMatches, searchStations } from "../lib/station-search.ts";

function station(number: number, name: string, address = ""): Station {
  return { id: String(number), number, name, address, lat: 45.76, lon: 4.83, mechanical: 1, electrical: 1, stands: 1, open: true };
}
const stations = [
  station(3001, "Part-Dieu / Villette", "12 rue de la Villette"),
  station(5001, "Saint-Jean", "Place Saint-Jean"),
  station(1002, "Hôtel de Ville", "Place de la Comédie"),
  station(4002, "Croix-Rousse", "Boulevard de la Croix-Rousse"),
  station(7003, "Jean Macé", "Avenue Jean Jaurès"),
  station(3012, "Sacré-Cœur", "Rue Baraban"),
  station(7040, "Stade de Gerland", "Avenue Tony Garnier"),
  station(5030, "St Irénée", "Montée du Gourguillon")
];
const found = (query: string) => searchStations(stations, query).map((item) => item.number);

test("hyphens, accents, case and word order never hide a station", () => {
  assert.deepEqual(found("part dieu"), [3001]);
  assert.deepEqual(found("Villette part"), [3001]);
  assert.deepEqual(found("hotel de ville"), [1002]);
  assert.deepEqual(found("CROIX ROUSSE"), [4002]);
});

test("a ligature typed or written as two letters names the same station", () => {
  for (const query of ["sacré cœur", "sacre coeur", "Sacré-Cœur"]) assert.deepEqual(found(query), [3012], query);
});

test("« St » finds « Saint » as well as the words it starts", () => {
  assert.deepEqual(found("st"), [5001, 7040, 5030]);
  assert.deepEqual(found("sta"), [7040]);
  assert.deepEqual(found("stade"), [7040]);
  assert.deepEqual(found("st irenee"), [5030]);
  assert.deepEqual(found("saint irenee"), [5030]);
});

test("« St » finds « Saint », and a word being typed already matches", () => {
  assert.deepEqual(found("st jean"), [5001]);
  assert.deepEqual(found("croi"), [4002]);
  assert.deepEqual(found("7003"), [7003]);
});

test("a word that no station holds is dropped only when it is a generic one", () => {
  assert.deepEqual(found("gare part dieu"), [3001]);
  assert.deepEqual(found("gare"), []);
  assert.deepEqual(found("bellecour part dieu"), []);
});

test("an empty query keeps the whole list, in its order", () => {
  assert.equal(searchStations(stations, "  "), stations);
});

test("a station named after the query is told apart from one that only has it in its address", () => {
  const byAddress = station(7004, "Garibaldi", "Rue Saint-Jean");
  assert.equal(nameMatches(stations[1], "saint jean"), true);
  assert.equal(nameMatches(byAddress, "saint jean"), false);
});

test("typing never moves the map: it receives the filtered stations, not the search results", () => {
  const page = readFileSync(new URL("../components/dashboard.tsx", import.meta.url), "utf8");
  assert.match(page, /<StationMap stations=\{pins\}/);
  assert.match(page, /const pins = useMemo\(\(\) => pinnedStations\(visible, chosen\)/);
  assert.match(page, /const found = useMemo\(\(\) => searchStations\(visible, query\)/);
});
