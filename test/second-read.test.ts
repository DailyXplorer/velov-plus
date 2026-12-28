import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Outcome } from "../lib/models.ts";
import { createOperations, runOnce } from "../lib/operations.ts";
import { createSecondRead } from "../lib/second-read.ts";

const refusal = new Error("401");
const settled = () => new Promise((resolve) => setImmediate(resolve));

function browser() {
  let token = "spent";
  const second = createSecondRead((error) => error === refusal);
  return {
    second,
    renew: () => { token = "fresh"; },
    refused: async () => { if (token === "spent") throw refusal; return token; }
  };
}

test("a read refused while another one renews the session waits for it, then reads once more", async () => {
  const { second, renew, refused } = browser();
  let answer = () => {};
  const winner = second(() => new Promise<string>((resolve) => { answer = () => { renew(); resolve("dashboard"); }; }));
  let reads = 0;
  const loser = second(() => { reads += 1; return refused(); });
  await settled();
  assert.equal(reads, 1, "the winner has not answered yet");
  answer();
  assert.equal(await winner, "dashboard");
  assert.equal(await loser, "fresh");
  assert.equal(reads, 2);
});

test("a read refused while an action is being sent waits for its answer, which may carry the new session", async () => {
  const operations = createOperations(() => null);
  let token = "spent";
  let answer = () => {};
  const sending = runOnce(operations, "rate:abc:trip-1", () => new Promise<Outcome>((resolve) => { answer = () => { token = "fresh"; resolve({ ok: true, httpStatus: 200, transactionState: null, code: null, message: null, detail: null }); }; }));
  await settled();
  let reads = 0;
  const second = createSecondRead((error) => error === refusal, () => operations.settled());
  const read = second(async () => { reads += 1; if (token === "spent") throw refusal; return token; });
  await settled();
  assert.equal(reads, 1);
  answer();
  await sending;
  assert.equal(await read, "fresh");
  await operations.settled();
});

test("a session that is really over is refused after two reads, even with several reads at once", async () => {
  const { second, refused } = browser();
  let reads = 0;
  const read = () => { reads += 1; return refused(); };
  const answers = await Promise.allSettled([second(read), second(read), second(read)]);
  assert.deepEqual(answers.map((answer) => answer.status), ["rejected", "rejected", "rejected"]);
  assert.equal(reads, 6);
});

test("any other failure is never read again", async () => {
  const { second } = browser();
  let reads = 0;
  await assert.rejects(second(async () => { reads += 1; throw new Error("503"); }), /503/);
  assert.equal(reads, 1);
});

test("only the account reads get a second chance: a write is still sent once", () => {
  const source = readFileSync("components/get-json.ts", "utf8");
  assert.match(source, /createSecondRead\(\(error\) => error instanceof ApiError && error\.status === 401, \(\) => operations\.settled\(\)\)/);
  assert.match(source, /return secondRead\(\(\) => readOnce\(url, schema, unavailable, signal, headers\)\);/);
  assert.doesNotMatch(source, /method:/);
  for (const file of ["components/account-actions.tsx", "components/bike-actions.tsx", "components/invite-friend.tsx", "components/via-action.tsx", "components/contact-support.tsx", "components/auto-renewal.tsx", "lib/bike-action.ts", "lib/trip-end.ts"]) assert.doesNotMatch(readFileSync(file, "utf8"), /second-?read/i, file);
});
