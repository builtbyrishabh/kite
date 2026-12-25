import { useSyncExternalStore } from "react";

// Holds what someone typed but has not saved. It outlives the page, so leaving, a new snapshot
// or a failed command never discards text. Pass undefined to let go of it.
export function unsaved<T>() {
  let held: ReadonlyMap<string, T> = new Map();
  const listeners = new Set<() => void>();
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  return {
    clear(key: string, saved: T | undefined) { if (held.get(key) === saved) this.hold(key, undefined); },
    hold(key: string, value: T | undefined) {
      const next = new Map(held);
      if (value === undefined) next.delete(key);
      else next.set(key, value);
      held = next;
      listeners.forEach(listener => listener());
    },
    useHeld: (key: string) => useSyncExternalStore(subscribe, () => held.get(key)),
    useAll: () => useSyncExternalStore(subscribe, () => held),
  };
}
