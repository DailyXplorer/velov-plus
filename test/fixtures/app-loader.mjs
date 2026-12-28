import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);

export async function resolve(specifier, context, next) {
  if (specifier === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
  if (specifier === "next/server") return next("next/server.js", context);
  if (/(^|\/)write-transport(\.ts)?$/.test(specifier)) return next(new URL("test/fixtures/write-transport.ts", root).href, context);
  const local = specifier.startsWith("@/") ? new URL(specifier.slice(2), root)
    : specifier.startsWith(".") && context.parentURL && !context.parentURL.includes("/node_modules/") ? new URL(specifier, context.parentURL) : null;
  if (!local) return next(specifier, context);
  const file = existsSync(fileURLToPath(local)) ? local : [".ts", ".tsx"].map((end) => new URL(local.href + end)).find((url) => existsSync(fileURLToPath(url)));
  return next(file?.href ?? specifier, context);
}
