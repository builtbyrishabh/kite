import { useSyncExternalStore } from "react";

// Values by key that outlive the page showing them. Pass undefined to let go of one.
export function kept<T>() {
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
    any: () => held.size > 0,
    useHeld: (key: string) => useSyncExternalStore(subscribe, () => held.get(key)),
    useAll: () => useSyncExternalStore(subscribe, () => held),
  };
}

const typed: (() => boolean)[] = [];

// Holds what someone typed but has not saved. Leaving the page, a new snapshot or a failed command never discards it.
export function unsaved<T>() {
  const store = kept<T>();
  typed.push(store.any);
  return store;
}

// All of it lives in this window and is gone when the window loads again.
export const somethingUnsaved = () => typed.some(any => any());

// A successful save replaces the version. Keep its editor locked even if the page remounts.
const saving = kept<boolean>();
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
