import { NextRequest, NextResponse } from "next/server.js";
import { refresh, verifyAccess, VelovError, type Tokens } from "./auth-protocol.ts";
import { ACCOUNT_HEADER, accountDigest } from "./operations.ts";

export const COOKIE = { access: "vv_access", refresh: "vv_refresh", identity: "vv_identity", device: "vv_device" };
export type Session = { email: string; accessToken: string; renewed: Tokens | null; device: string | null };
type Renewal = Pick<Session, "renewed" | "device">;

const UNAVAILABLE = "Le service est momentanément indisponible. Réessayez dans un instant.";

class RenewedError extends VelovError {
  readonly renewal: Renewal;
  constructor(code: VelovError["code"], message: string, renewal: Renewal) {
    super(code, message);
    this.renewal = renewal;
  }
}

function writeCookie(response: NextResponse, name: string, value: string, maxAge: number | null) {
  response.cookies.set(name, value, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", ...(maxAge === null ? {} : { maxAge }) });
}

export function deviceOf(request: NextRequest) {
  const value = request.cookies.get(COOKIE.device)?.value;
  return value && /^[a-zA-Z0-9-]{16,80}$/.test(value) ? value : null;
}

export function setDeviceCookie(response: NextResponse, deviceId: string) {
  writeCookie(response, COOKIE.device, deviceId, 365 * 86_400);
}

export function setSessionCookies(response: NextResponse, tokens: Tokens, deviceId?: string | null) {
  const lifetime = tokens.refresh_expires_in || null;
  writeCookie(response, COOKIE.access, tokens.access_token, tokens.expires_in);
  writeCookie(response, COOKIE.refresh, tokens.refresh_token, lifetime);
  writeCookie(response, COOKIE.identity, tokens.id_token, lifetime);
  if (deviceId) setDeviceCookie(response, deviceId);
}

export function clearSessionCookies(response: NextResponse) {
  for (const name of [COOKIE.access, COOKIE.refresh, COOKIE.identity]) writeCookie(response, name, "", 0);
}

export function forgetSession() {
  const response = jsonResponse({ connected: false });
  clearSessionCookies(response);
  return response;
}

export async function getSession(request: NextRequest): Promise<Session | null> {
  const device = deviceOf(request);
  const access = request.cookies.get(COOKIE.access)?.value;
  if (access) {
    try { return { email: await verifyAccess(access), accessToken: access, renewed: null, device }; }
    catch {}
  }
  const token = request.cookies.get(COOKIE.refresh)?.value;
  if (!token) return null;
  const tokens = await refresh(token);
  try { return { email: await verifyAccess(tokens.access_token), accessToken: tokens.access_token, renewed: tokens, device }; }
  catch (error) {
    const known = error instanceof VelovError;
    throw new RenewedError(known ? error.code : "unavailable", known ? error.message : UNAVAILABLE, { renewed: tokens, device });
  }
}

export function jsonResponse(data: unknown, session: Renewal | null = null, status = 200) {
  const response = NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
  if (session?.renewed) setSessionCookies(response, session.renewed, session.device);
  return response;
}

export const ACCOUNT_CHANGED = "Le compte a changé dans un autre onglet. Rechargez la page.";

export async function sameAccount(request: Request, session: Session) {
  return request.headers.get(ACCOUNT_HEADER) === await accountDigest(session.email);
}

export async function readsOtherAccount(request: Request, session: Session) {
  return request.headers.has(ACCOUNT_HEADER) && !await sameAccount(request, session);
}

export const NOTHING_SENT = "Vélo’v ne répond pas. Rien n’a été envoyé.";

export async function beforeSend<T>(read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch (error) {
    if (error instanceof VelovError && error.code === "expired") throw error;
    throw error instanceof RenewedError ? new RenewedError("unsent", NOTHING_SENT, error.renewal) : new VelovError("unsent", NOTHING_SENT);
  }
}

export function errorResponse(error: unknown, session: Session | null = null) {
  const known = error instanceof VelovError;
  const status = known ? error.code === "expired" ? 401 : error.code === "origin" ? 403 : error.code === "credentials" ? 401 : error.code === "device" ? 409 : error.code === "unsent" ? 424 : 503 : 503;
  const response = jsonResponse({ error: known ? error.message : UNAVAILABLE, code: known ? error.code === "unsent" ? "local.unavailable" : error.code : "unavailable" }, session ?? (error instanceof RenewedError ? error.renewal : null), status);
  if (status === 401 && session && !session.renewed) writeCookie(response, COOKIE.access, "", 0);
  return response;
}
