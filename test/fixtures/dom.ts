import { register } from "node:module";
import { Window } from "happy-dom";

const browser = new Window({ url: "https://velovplus.test/" });
const shared = ["window", "document", "localStorage", "location", "history", "navigator", "Node", "Element", "HTMLElement", "HTMLIFrameElement", "HTMLInputElement", "HTMLTextAreaElement", "HTMLDialogElement", "Event", "EventTarget", "MouseEvent", "PointerEvent", "KeyboardEvent", "InputEvent", "HashChangeEvent", "MutationObserver", "ResizeObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"] as const;
for (const name of shared) {
  const value = name === "window" ? browser : (browser as unknown as Record<string, unknown>)[name];
  Object.defineProperty(globalThis, name, { value: typeof value === "function" && /^[a-z]/.test(name) ? value.bind(browser) : value, configurable: true, writable: true });
}
Object.defineProperty(navigator, "locks", { value: { request: (_name: string, run: () => Promise<unknown>) => run() }, configurable: true });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
browser.HTMLElement.prototype.getClientRects = (() => [{}]) as never;
browser.HTMLElement.prototype.getBoundingClientRect = (() => ({ left: 0, top: 0, right: 640, bottom: 220, width: 640, height: 220, x: 0, y: 0 })) as never;

register("./app-loader.mjs", import.meta.url);
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");

export const settle = (ms = 0) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

export async function render(view: Parameters<ReturnType<typeof createRoot>["render"]>[0]) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(() => root.render(view));
  await settle();
  return {
    host,
    show: async (next: typeof view) => { await act(() => root.render(next)); await settle(); },
    leave: async () => { await act(() => root.unmount()); host.remove(); }
  };
}

export const button = (label: string) => [...document.querySelectorAll("button")].findLast((item) => item.textContent?.includes(label) || item.getAttribute("aria-label") === label);

export async function press(target: string | Element, wait = 0) {
  const element = typeof target === "string" ? button(target) : target;
  if (!element) throw new Error(`Bouton introuvable : ${String(target)}`);
  await act(() => { element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  await settle(wait);
}

export async function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

export { act, createElement };
