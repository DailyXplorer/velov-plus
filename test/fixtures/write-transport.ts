type Send = (url: string, init: RequestInit) => Response | Promise<Response>;

export const writes: { url: string; init: RequestInit }[] = [];
let respond: Send | null = null;

export function answerWrites(answer: Send | null) {
  writes.length = 0;
  respond = answer;
}

export const sendWrite = (async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = input instanceof Request ? input.url : String(input);
  writes.push({ url, init });
  if (!respond) throw new Error(`write call in a unit test: ${url}`);
  return respond(url, init);
}) as typeof fetch;

export const sendByMethod = ((input: string | URL | Request, init: RequestInit = {}) => (init.method ?? "GET").toUpperCase() === "GET" ? fetch(input, init) : sendWrite(input, init)) as typeof fetch;
