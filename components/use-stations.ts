import { useCallback, useEffect, useRef, useState } from "react";
import { stationsSchema, type Resource, type Station } from "@/lib/models";
import { isStale } from "@/lib/refresh-gate";
import { REFRESH_FAILED, toaster } from "@/lib/toast";
import { getJson, loadError } from "./get-json";

type StationData = { stations: Station[]; updatedAt: string };
const unavailable = "Les stations sont momentanément indisponibles.";

export function useStations(watching = true) {
  const [resource, setResource] = useState<Resource<StationData>>({ kind: "loading" });
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const loadedAt = useRef<number | null>(null);
  const failed = useRef(false);
  const reload = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    getJson("/api/stations", stationsSchema, unavailable)
      .then((data) => { loadedAt.current = Date.now(); setResource({ kind: "ready", data }); }, (error: unknown) => {
        const failure = loadError(error, unavailable);
        if (loadedAt.current !== null) toaster.show(REFRESH_FAILED);
        else { failed.current = true; setResource({ kind: "error", ...failure }); }
      })
      .finally(() => { inFlight.current = false; setPending(false); });
  }, []);
  useEffect(() => {
    if (!watching) return;
    const back = () => { if (document.visibilityState === "visible" && isStale(loadedAt.current, failed.current)) reload(); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [watching, reload]);
  return { resource, pending, inFlight, reload };
}
