type Tone = "error" | "done";
export type Toast = { id: number; message: string; tone: Tone };
export const REFRESH_FAILED = "L’actualisation n’a pas abouti. Réessayez dans un instant.";

export function createToaster(duration = 5_000) {
  let shown: Toast | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastId = 0;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());

  function dismiss(id: number) {
    if (shown?.id !== id) return;
    clearTimeout(timer);
    shown = null;
    notify();
  }

  function show(message: string, tone: Tone = "error") {
    clearTimeout(timer);
    if (shown?.message !== message) {
      shown = { id: ++lastId, message, tone };
      notify();
    }
    const { id } = shown;
    timer = setTimeout(() => dismiss(id), duration);
  }

  return {
    show: (message: string) => show(message),
    confirm: (message: string) => show(message, "done"),
    dismiss,
    current: () => shown,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };
}

export const toaster = createToaster();

export function favoriteSaved(station: string, on: boolean) {
  return on ? `La station ${station} a été ajoutée à vos favoris.` : `La station ${station} a été retirée de vos favoris.`;
}

export function favoriteUnsure(station: string, on: boolean) {
  return `Vélo’v ne répond pas. La station ${station} a peut-\u2060être été ${on ? "ajoutée à" : "retirée de"} vos favoris. Touchez son étoile pour vérifier.`;
}
