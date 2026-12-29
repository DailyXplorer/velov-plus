import { haversine, type Point } from "./geo.ts";
import type { Resource, Station } from "./models.ts";

export type StationFilter = "all" | "favorites" | "available" | "electrical" | "stands";
export type PinMetric = "bikes" | "electrical" | "stands";

const pinCounts: Record<PinMetric, (station: Station) => number> = {
  bikes: (station) => station.mechanical + station.electrical,
  electrical: (station) => station.electrical,
  stands: (station) => station.stands
};
const pinNouns: Record<PinMetric, [one: string, many: string]> = { bikes: ["vélo", "vélos"], electrical: ["vélo électrique", "vélos électriques"], stands: ["place libre", "places libres"] };

export function pinMetric(filter: StationFilter): PinMetric {
  return filter === "electrical" || filter === "stands" ? filter : "bikes";
}

export function pinCount(station: Station, metric: PinMetric) {
  return pinCounts[metric](station);
}

export function pinLabel(station: Station, metric: PinMetric) {
  const count = pinCount(station, metric);
  return `${station.name}, ${count}\u00a0${pinNouns[metric][count > 1 ? 1 : 0]}`;
}

export function matchesFilter(station: Station, filter: StationFilter, favorites: ReadonlySet<number>) {
  return (filter !== "favorites" || favorites.has(station.number))
    && (filter !== "available" || station.mechanical + station.electrical > 0)
    && (filter !== "electrical" || station.electrical > 0)
    && (filter !== "stands" || station.stands > 0);
}

const BELLECOUR = 2002;

export function chosenStation(stations: Station[], visible: Station[], selected: string | null, always: boolean): Station | undefined {
  return stations.find((station) => station.id === selected) ?? (always ? visible.find((station) => station.number === BELLECOUR) ?? visible[0] : undefined);
}

export function pinnedStations(visible: Station[], chosen: Station | undefined): Station[] {
  return !chosen || visible.some((station) => station.id === chosen.id) ? visible : [...visible, chosen];
}

export function selectionUnder(filter: StationFilter, stations: Station[], selected: string | null, favorites: ReadonlySet<number>): string | null {
  return stations.some((station) => station.id === selected && matchesFilter(station, filter, favorites)) ? selected : null;
}

export function openedStation(stations: Station[], opened: Station | null): Station | null {
  return opened && (stations.find((station) => station.id === opened.id) ?? opened);
}

export function nearestSupplied(stations: Station[], here: Point, filter: StationFilter, favorites: ReadonlySet<number>, count = 3): Station[] {
  return stations
    .filter((station) => station.open && matchesFilter(station, filter, favorites) && (filter === "stands" ? station.stands > 0 : station.mechanical + station.electrical > 0))
    .sort((left, right) => haversine(here, left) - haversine(here, right))
    .slice(0, count);
}

export const NONE_OPEN = "Aucune station ouverte ne correspond à ce filtre.";

export function locateMessage(resource: { kind: "loading" | "error" | "ready" }, supplied: number): string | null {
  if (resource.kind === "loading") return "Les stations sont en cours de chargement. Réessayez dans un instant.";
  if (resource.kind === "error") return "Les stations sont momentanément indisponibles.";
  return supplied ? null : NONE_OPEN;
}

type Asked = { query: string; openings: number };
type Explored = { resource: Resource<{ stations: Station[] }>; query: string; selected: string | null; openings: number; filter: StationFilter; favorites: ReadonlySet<number>; covered: boolean };

export function answerLocation(here: Point, asked: Asked, { resource, query, selected, openings, filter, favorites, covered }: Explored): { supplied: Station[]; message: string | null } | null {
  const searching = query !== "" && query !== asked.query;
  const opened = selected !== null && openings !== asked.openings;
  if (covered || searching || opened) return null;
  const supplied = nearestSupplied(resource.kind === "ready" ? resource.data.stations : [], here, filter, favorites);
  return { supplied, message: locateMessage(resource, supplied.length) };
}
