import { createHash } from "node:crypto";
import { ACCOUNT_HEADER, ONCE_HEADER } from "./operations.ts";

export const ANSWER_KEPT = 2 * 60_000;
const SENDER = ["origin", "cookie", ACCOUNT_HEADER, ONCE_HEADER];

export function once<Args extends [Request, ...unknown[]]>(handle: (...args: Args) => Promise<Response>, now: () => number = Date.now) {
  const answers = new Map<string, { answer: Promise<Response>; expiresAt: number }>();
  return async (...args: Args): Promise<Response> => {
    const [request] = args;
    if (!/^[\w-]{16,64}$/.test(request.headers.get(ONCE_HEADER) ?? "")) return handle(...args);
    for (const [old, { expiresAt }] of answers) if (expiresAt <= now()) answers.delete(old);
    const key = createHash("sha256").update(JSON.stringify([request.method, new URL(request.url).pathname, ...SENDER.map((name) => request.headers.get(name))])).digest("base64url");
    const answer = answers.get(key)?.answer ?? handle(...args);
    if (!answers.has(key)) answers.set(key, { answer, expiresAt: now() + ANSWER_KEPT });
    return (await answer).clone();
  };
}
