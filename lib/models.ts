import { z } from "zod";

export const profileSchema = z.object({
  firstName: z.string(), lastName: z.string(), email: z.string(),
  locked: z.boolean(), complete: z.boolean(),
  phoneNumber: z.string().nullable(), address: z.string().nullable(), addressComplement: z.string().nullable(),
  zipCode: z.string().nullable(), city: z.string().nullable(), country: z.string().nullable(), favorites: z.array(z.number())
});
export const tripSchema = z.object({
  id: z.string(), status: z.string(), startedAt: z.string().nullable(), endedAt: z.string().nullable(),
  startStation: z.string().nullable(), endStation: z.string().nullable(),
  startStationNumber: z.number().nullable(), endStationNumber: z.number().nullable(),
  startStand: z.number().nullable(), endStand: z.number().nullable(), distance: z.number().nullable(),
  bikeNumber: z.number().nullable(), bikeType: z.enum(["mechanical", "electrical", "unknown"]),
  duration: z.number().nullable(), price: z.number().nullable(), fullPrice: z.number().nullable(), discount: z.number(),
  pointsEarned: z.number(), pointsSpent: z.number(),
  litigious: z.boolean(), isRated: z.boolean().nullable(), token: z.string().nullable(), origin: z.number().nullable()
});
export const rewardMovementSchema = z.object({
  id: z.string(), date: z.string().nullable(), label: z.string(), amount: z.number()
});
export const subscriptionSchema = z.object({
  id: z.string().nullable(), title: z.string(), type: z.string(), validUntil: z.string().nullable(), active: z.boolean(), autoRenewal: z.boolean().nullable(), autoRenewalAllowed: z.boolean().default(false)
});
export const receiptSchema = z.object({ subscriptionId: z.string(), periodId: z.string(), title: z.string(), start: z.string().nullable(), end: z.string().nullable() });
export const dashboardSchema = z.object({
  profile: profileSchema,
  rewards: z.object({ balance: z.number().nullable(), total: z.number().nullable(), autoSpend: z.boolean().nullable(), movements: z.array(rewardMovementSchema).nullable(), rules: z.array(z.object({ name: z.string(), label: z.string(), points: z.number(), kind: z.enum(["earn", "spend"]) })) }),
  subscription: z.union([subscriptionSchema, z.literal("unavailable")]).nullable(), paymentValid: z.boolean().nullable(),
  receipts: z.array(receiptSchema).nullable(),
  trips: z.array(tripSchema).nullable(), ongoing: z.array(tripSchema).nullable(), bookings: z.number().nullable(),
  updatedAt: z.string(), warnings: z.array(z.string())
});
export const stationSchema = z.object({
  id: z.string(), number: z.number(), name: z.string(), address: z.string(),
  lat: z.number(), lon: z.number(), mechanical: z.number(), electrical: z.number(),
  stands: z.number(), open: z.boolean()
});
export const stationsSchema = z.object({ stations: z.array(stationSchema), updatedAt: z.string() });
export const bikeSchema = z.object({
  number: z.number(), type: z.enum(["mechanical", "electrical", "other"]), standNumber: z.number().nullable(),
  status: z.string().nullable(), statusLabel: z.string().nullable(), isReserved: z.boolean(),
  rating: z.object({ value: z.number(), count: z.number(), lastAt: z.string().nullable() }).nullable(),
  batteryPercent: z.number().nullable(), frameId: z.string().nullable(),
  lastTripAt: z.string().nullable(), lastControlAt: z.string().nullable(),
  nextCheckAt: z.string().nullable(), lastSignalAt: z.string().nullable(),
  nextReviewAt: z.string().nullable()
});
export type Dashboard = z.infer<typeof dashboardSchema>;
export type Trip = z.infer<typeof tripSchema>;
export type Receipt = z.infer<typeof receiptSchema>;
export type Station = z.infer<typeof stationSchema>;
export type Bike = z.infer<typeof bikeSchema>;
export type Page = "overview" | "trips" | "stats" | "points" | "stations" | "account";
export type LoadError = { message: string };
export type Resource<T> = { kind: "loading" } | { kind: "ready"; data: T } | ({ kind: "error" } & LoadError);

export const rateBodySchema = z.discriminatedUnion("recommended", [
  z.object({ bikeNumber: z.number().int().positive(), recommended: z.literal(true), rating: z.null() }).strict(),
  z.object({ bikeNumber: z.number().int().positive(), recommended: z.literal(false), rating: z.union([z.literal(30), z.literal(60)]) }).strict()
]);
export type RateBody = z.infer<typeof rateBodySchema>;

const RATING_WINDOW = 3 * 3_600_000;
export function canRate(trip: Trip, now = Date.now()) {
  const ended = trip.endedAt ? new Date(trip.endedAt).getTime() : NaN;
  return trip.status === "FINISHED" && trip.bikeNumber != null && trip.isRated === false && now - ended < RATING_WINDOW;
}

export const loginSchema = z.object({ email: z.email().max(254), code: z.string().regex(/^\d{6}$/) });

export function stationTitle(name: string) {
  return name.replace(/^\d+\s*[-–/]\s*/, "").replace(/^lyon\s*\(?\s*0?\d{1,2}\s*\)?\s*[-–]\s*/i, "").toLocaleLowerCase("fr-FR")
    .replace(/(^|[\s/(\-’'])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toLocaleUpperCase("fr-FR"))
    .replace(/(\s)([DL])(['’])(?=\p{L})/gu, (_, space: string, letter: string, apostrophe: string) => space + letter.toLowerCase() + apostrophe);
}

export function formatDate(value: string | null, options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) {
  if (!value) return "Date indisponible";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Date indisponible";
  return new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", ...options }).format(date);
}

const relative = new Intl.RelativeTimeFormat("fr-FR");
const relativeSteps: [Intl.RelativeTimeFormatUnit, number][] = [["minute", 60], ["hour", 24], ["day", 30], ["month", 12], ["year", Infinity]];

export function fromNow(value: string | null, now = Date.now()) {
  if (!value) return null;
  const minutes = (new Date(value).getTime() - now) / 60_000;
  if (!Number.isFinite(minutes)) return null;
  let amount = Math.abs(minutes);
  if (amount < 1) return "à l’instant";
  for (const [unit, size] of relativeSteps) {
    if (amount < size) return relative.format(Math.sign(minutes) * Math.floor(amount), unit).replace(/(\d) /, "$1\u00a0");
    amount /= size;
  }
  return null;
}

export function capitalize(text: string) {
  return text.charAt(0).toLocaleUpperCase("fr-FR") + text.slice(1);
}

const PARTICLES = new Set(["de", "du", "des", "la", "le"]);

export function formatName(name: string) {
  return name.trim().toLocaleLowerCase("fr-FR").split(/\s+/).filter(Boolean).map((word, index) => index > 0 && PARTICLES.has(word) ? word : word.split("-").map((part, partIndex) => {
    const elided = /^d[’']./u.exec(part);
    if (elided) return `${index > 0 || partIndex > 0 ? "d" : "D"}${part.charAt(1)}${capitalize(part.slice(2))}`;
    return part.split(/(?<=[’'])/u).map(capitalize).join("");
  }).join("-")).join(" ");
}

export function formatCount(value: number) {
  return value.toLocaleString("fr-FR");
}

export function formatCountSans(value: number) {
  return formatCount(value).replace(/\u202f/g, "\u00a0");
}

export function formatPhone(raw: string) {
  const compact = raw.replace(/[\s.()-]/g, "");
  const international = /^\+33([1-9])(\d{8})$/.exec(compact);
  if (international) return ["+33", international[1], ...pairs(international[2])].join("\u00a0");
  return /^0[1-9]\d{8}$/.test(compact) ? pairs(compact).join("\u00a0") : raw;
}

function pairs(digits: string) {
  return digits.match(/\d{2}/g) ?? [];
}

export function formatDuration(minutes: number) {
  const whole = Math.round(minutes);
  return whole >= 60 ? `${formatCountSans(Math.floor(whole / 60))} h ${whole % 60} min` : `${whole} min`;
}

export function formatPrice(cents: number) {
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format(cents / 100);
}

export const BOOKING_MINUTES = 15;
export const BOOKING_POINTS = 10;
export const RELEASE_DISTANCE = 200;
export const RELEASE_SECONDS = 60;
const positive = z.number().int().positive();
export const bookBodySchema = z.object({ stationNumber: positive, bikeNumber: positive }).strict();
export const unlockBodySchema = z.object({ stationNumber: positive, standNumber: positive, bikeNumber: positive, second: z.boolean().optional() }).strict();
export type BookBody = z.infer<typeof bookBodySchema>;
export type UnlockBody = z.infer<typeof unlockBodySchema>;
export const bookingSchema = z.object({
  id: z.string(), stationNumber: z.number(), stationName: z.string(), standNumber: z.number().nullable(), bikeNumber: z.number().nullable(),
  endsAt: z.string().nullable(), lat: z.number().nullable(), lon: z.number().nullable()
});
export type Booking = z.infer<typeof bookingSchema>;
export const outcomeSchema = z.object({
  ok: z.boolean(), httpStatus: z.number(), transactionState: z.string().nullable(), code: z.string().nullable(), message: z.string().nullable(), detail: z.string().nullable()
});
export type Outcome = z.infer<typeof outcomeSchema>;
export const bookResultSchema = outcomeSchema.extend({ booking: bookingSchema.nullable() });
export const unlockResultSchema = outcomeSchema.extend({ ongoing: z.array(tripSchema).nullable() });
export type BookResult = z.infer<typeof bookResultSchema>;
export type UnlockResult = z.infer<typeof unlockResultSchema>;

const pathId = z.string().regex(/^[\w-]{1,64}$/);
const line = (max: number) => z.string().trim().max(max).regex(/^[^\p{Cc}]*$/u);
export const NAME_MAX = 50;
const personName = z.string().trim().transform((value) => value.replace(/ {2,}/g, " ")).pipe(z.string().min(1).max(NAME_MAX).regex(/^\p{L}[\p{L}\p{M} ’'-]*$/u));
export const autoSpendBodySchema = z.object({ autoSpend: z.boolean() }).strict();
export const receiptBodySchema = z.object({ subscriptionId: pathId, periodId: pathId }).strict();
export const ADDRESS_MAX = 38;
export const profileBodySchema = z.object({
  firstName: personName.optional(),
  lastName: personName.optional(),
  address: z.object({ name: line(ADDRESS_MAX).min(1), complement: line(ADDRESS_MAX) }).strict().optional(),
  zipCode: line(10).regex(/^[A-Za-z0-9][A-Za-z0-9 -]{1,9}$/).optional(),
  city: line(60).min(1).optional(),
  country: z.string().regex(/^[A-Z]{2}$/).optional(),
  phoneNumber: z.string().regex(/^\+[1-9]\d{7,14}$/).optional()
}).strict().refine((body) => Object.keys(body).length > 0);
export type ProfileBody = z.infer<typeof profileBodySchema>;

export function normalizePhone(raw: string, country: string | null) {
  const compact = raw.replace(/^(\s*(?:\+|00)[\d\s.-]*)\(0\)/, "$1").replace(/[\s.()-]/g, "");
  const french = /^(?:\+|00)330([1-9]\d{8})$/.exec(compact);
  if (french) return `+33${french[1]}`;
  if (compact.startsWith("00")) return `+${compact.slice(2)}`;
  if (country === "FR" && /^0[1-9]\d{8}$/.test(compact)) return `+33${compact.slice(1)}`;
  return compact;
}

export const autoSpendResultSchema = outcomeSchema.extend({ autoSpend: z.boolean().nullable() });
export type AutoSpendResult = z.infer<typeof autoSpendResultSchema>;

export function loginError(text: string): string {
  try {
    const data: unknown = JSON.parse(text);
    if (data && typeof data === "object" && "error" in data && typeof data.error === "string") return data.error;
  } catch {}
  return "La connexion n’a pas abouti. Réessayez.";
}
