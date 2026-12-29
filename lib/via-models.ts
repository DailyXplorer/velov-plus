import { z } from "zod";
import type { Station } from "./models.ts";
import { haversine, type Point } from "./geo.ts";
import { searchStations } from "./station-search.ts";

export const viaBodySchema = z.object({ stationNumber: z.number().int().positive().safe(), tripId: z.string().min(1).max(200).optional() }).strict();
export type ViaBody = z.infer<typeof viaBodySchema>;

export function fullStations(stations: Station[], query: string, position: Point | null) {
  return searchStations(stations.filter((station) => station.open && station.stands === 0), query)
    .toSorted((a, b) => (position ? haversine(position, a) - haversine(position, b) : 0) || a.name.localeCompare(b.name, "fr"));
}
