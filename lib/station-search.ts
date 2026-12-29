import type { Station } from "./models.ts";

const GENERIC = new Set(["gare", "station", "place", "rue", "metro", "quai", "avenue", "boulevard", "cours", "lyon", "velov", "de", "du", "des", "la", "le", "les", "l", "d"]);
const SAME: Record<string, string> = { st: "saint", ste: "sainte" };

function words(text: string) {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replaceAll("œ", "oe").replaceAll("æ", "ae").split(/[^a-z0-9]+/).filter(Boolean);
}

function holds(has: string[], terms: string[]) {
  return terms.every((term) => has.some((word) => [word, SAME[word]].some((written) => written?.startsWith(term) || written?.startsWith(SAME[term] ?? term))));
}

export function nameMatches(station: Station, query: string) {
  return holds(words(station.name), words(query).filter((word) => !GENERIC.has(word)));
}

export function searchStations(stations: Station[], query: string) {
  const wanted = words(query);
  if (!wanted.length) return stations;
  const index = stations.map((station) => ({ station, has: words(`${station.name} ${station.address} ${station.number}`) }));
  const match = (terms: string[]) => index.filter(({ has }) => holds(has, terms)).map(({ station }) => station);
  const exact = match(wanted);
  if (exact.length) return exact;
  const useful = wanted.filter((word) => !GENERIC.has(word));
  return useful.length && useful.length < wanted.length ? match(useful) : [];
}
