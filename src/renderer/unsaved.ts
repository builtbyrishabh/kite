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
    restore(key: string, value: T) { if (!held.has(key)) this.hold(key, value); },
    clear(key: string, saved: T | undefined) { if (held.get(key) === saved) this.hold(key, undefined); },
    hold(key: string, value: T | undefined) {
      const next = new Map(held);
      if (value === undefined) next.delete(key);
      else next.set(key, value);
      held = next;
      listeners.forEach(listener => listener());
    },
    peek: (key: string) => held.get(key),
    useHeld: (key: string) => useSyncExternalStore(subscribe, () => held.get(key)),
    useAll: () => useSyncExternalStore(subscribe, () => held),
  };
}

// A successful save replaces the version. Keep its editor locked even if the page remounts.
const saving = unsaved<boolean>();
export function useSaving(key: string) {
  return {
    saving: !!saving.useHeld(key),
    async save<T>(write: () => Promise<T>) {
      saving.hold(key, true);
      try { return await write(); }
      finally { saving.hold(key, undefined); }
    },
  };
}
