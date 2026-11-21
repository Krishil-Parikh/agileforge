// Per-screen key handlers. The active screen gets first refusal on a key; unhandled keys fall through to the
// global keymap. Registration is scoped to the component's lifetime.
import { onCleanup } from "solid-js";

export type ScreenKeyHandler = (key: string) => boolean;

const handlers = new Map<string, ScreenKeyHandler>();

export function registerScreenKeys(screen: string, h: ScreenKeyHandler): void {
  handlers.set(screen, h);
  onCleanup(() => {
    if (handlers.get(screen) === h) handlers.delete(screen);
  });
}

export function dispatchScreenKey(screen: string, key: string): boolean {
  return handlers.get(screen)?.(key) ?? false;
}
