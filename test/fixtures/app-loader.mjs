import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import typescript from "typescript";

const root = new URL("../../", import.meta.url);

export async function resolve(specifier, context, next) {
  if (specifier === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
  if (specifier === "next/server") return next("next/server.js", context);
  if (specifier === "next/dynamic") return { url: "data:text/javascript,export default () => () => null", shortCircuit: true };
  if (/(^|\/)write-transport(\.ts)?$/.test(specifier)) return next(new URL("test/fixtures/write-transport.ts", root).href, context);
  const local = specifier.startsWith("@/") ? new URL(specifier.slice(2), root)
    : specifier.startsWith(".") && context.parentURL && !context.parentURL.includes("/node_modules/") ? new URL(specifier, context.parentURL) : null;
  if (!local) return next(specifier, context);
  const file = existsSync(fileURLToPath(local)) ? local : [".ts", ".tsx"].map((end) => new URL(local.href + end)).find((url) => existsSync(fileURLToPath(url)));
  return next(file?.href ?? specifier, context);
}

export async function load(url, context, next) {
  if (!url.endsWith(".tsx")) return next(url, context);
  const { outputText } = typescript.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022, jsx: typescript.JsxEmit.ReactJSX } });
  return { format: "module", source: outputText, shortCircuit: true };
}
