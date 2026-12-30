import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { scrubbedProfileMeta } from "@/lib/checks";
import { OPERATIONS_KEY, accountDigest, createOperations } from "@/lib/operations";

export const operations = createOperations(() => typeof localStorage === "undefined" ? null : localStorage, Date.now, () => typeof navigator === "undefined" || !navigator.locks ? null : { request: <T,>(name: string, run: () => Promise<T>) => navigator.locks.request(name, run) as Promise<T> });

if (typeof window !== "undefined") {
  void operations.convert("profile:", scrubbedProfileMeta);
  window.addEventListener("storage", (event) => { if (event.key === OPERATIONS_KEY || event.key === null) operations.changed(); });
}

function useVersion() {
  return useSyncExternalStore(operations.subscribe, operations.version, () => 0);
}

export function useOperation(key: string | null) {
  useVersion();
  return key ? operations.get(key) : null;
}

export function useSending(key?: string | null) {
  useVersion();
  return operations.sending(key);
}

export function useHeldBack(held: boolean) {
  useEffect(() => {
    if (!held) return;
    const hold = () => { if (!window.history.state?.held) window.history.pushState({ ...window.history.state, held: true }, "", window.location.href); };
    hold();
    window.addEventListener("popstate", hold);
    return () => window.removeEventListener("popstate", hold);
  }, [held]);
}

export const SETTLED_PAUSE = 800;

export function useSettledPause(checkShown: string | null) {
  const settledAt = useRef(0);
  useEffect(() => checkShown ? () => { settledAt.current = Date.now(); } : undefined, [checkShown]);
  return () => Date.now() - settledAt.current < SETTLED_PAUSE;
}

export function useAccountKey(account: string) {
  const [digest, setDigest] = useState<{ account: string; value: string } | null>(null);
  useEffect(() => {
    let live = true;
    void accountDigest(account).then((value) => { if (live) setDigest({ account, value }); }, () => {});
    return () => { live = false; };
  }, [account]);
  return digest?.account === account ? digest.value : null;
}
