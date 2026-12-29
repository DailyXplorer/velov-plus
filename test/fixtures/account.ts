import { SignJWT, exportJWK, generateKeyPair } from "jose";

const CLIENT_ID = "vls-web-lyon";
const REALM = "https://iam.cyclocity.fr/realms/vls-default";

const { publicKey, privateKey } = await generateKeyPair("RS256");
const certs = { keys: [{ ...await exportJWK(publicKey), kid: "test", alg: "RS256", use: "sig" }] };

export const certsAnswer = () => Response.json(certs);

export function accessToken(email: string, claims: Record<string, unknown> = {}, expires: string | number = "30m") {
  return new SignJWT({ azp: CLIENT_ID, preferred_username: email, ...claims }).setProtectedHeader({ alg: "RS256", kid: "test" }).setIssuer(REALM).setIssuedAt().setExpirationTime(expires).sign(privateKey);
}

export async function tokensOf(email: string, refresh_token: string, claims: Record<string, unknown> = {}) {
  return { access_token: await accessToken(email, claims), refresh_token, id_token: "identity", expires_in: 1800, refresh_expires_in: 2_500_000 };
}
