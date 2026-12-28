import { z } from "zod";
import { accountDigest } from "./operations.ts";

const savedSchema = z.array(z.object({ code: z.string().min(1), createdAt: z.string() }));
export type SavedPromo = z.infer<typeof savedSchema>[number];
type Store = Pick<Storage, "getItem" | "setItem">;

export const promoKey = (digest: string) => `velov:promocodes:v1:${digest}`;

export async function promoStorageKey(account: string): Promise<string> {
  return promoKey(await accountDigest(account));
}

export function readPromoCodes(storage: Store, key: string): SavedPromo[] {
  const raw = storage.getItem(key);
  return raw === null ? [] : savedSchema.parse(JSON.parse(raw));
}

export function unseenPromo(shown: SavedPromo[], saved: SavedPromo[]): SavedPromo | null {
  return saved.findLast((entry) => !shown.some((item) => item.code === entry.code)) ?? null;
}

export function preparePromoStorage(storage: Store, key: string): SavedPromo[] {
  const codes = readPromoCodes(storage, key);
  storage.setItem(key, JSON.stringify(codes));
  return codes;
}

export function savePromoCode(storage: Store, key: string, code: string): SavedPromo[] {
  const current = readPromoCodes(storage, key);
  const next = current.some((entry) => entry.code === code) ? current : [...current, { code, createdAt: new Date().toISOString() }];
  storage.setItem(key, JSON.stringify(next));
  return next;
}

export function removePromoCode(storage: Store, key: string, code: string): SavedPromo[] {
  const next = readPromoCodes(storage, key).filter((entry) => entry.code !== code);
  storage.setItem(key, JSON.stringify(next));
  return next;
}

export function deferPromoCode(storage: Store, key: string, code: string): SavedPromo[] {
  const current = readPromoCodes(storage, key);
  const next = [...current.filter((entry) => entry.code !== code), ...current.filter((entry) => entry.code === code)];
  storage.setItem(key, JSON.stringify(next));
  return next;
}
