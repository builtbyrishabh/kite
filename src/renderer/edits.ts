import { useMemo } from "react";
import { unsaved } from "./unsaved.ts";
import { refresh } from "./workspace.ts";

// Only what is new is an edit. A form that also kept what it merely shows would later write that over a newer value.
export function difference<T extends object>(shown: T, change: Partial<T>) {
  const different = { ...change };
  for (const field in different) if (JSON.stringify(different[field]) === JSON.stringify(shown[field])) delete different[field];
  return different;
}

// What someone changed in a form, by key. It outlives the page and is let go only when it is saved, undone or discarded.
export function drafts<T extends object>() {
  const held = unsaved<Partial<T>>();
  let saving = 0;
  const hold = (key: string, changes: Partial<T>) => held.hold(key, Object.keys(changes).length ? changes : undefined);
  return {
    ...held,
    edit(key: string, saved: T, change: Partial<T>) {
      const before = held.peek(key);
      const next = { ...before, ...difference({ ...saved, ...before }, change) };
      // A save under way is about to replace the saved value. Whoever types the old one back means it.
      hold(key, saving ? next : difference(saved, next));
    },
    async save(key: string, task: () => Promise<unknown>) {
      const sent = held.peek(key);
      saving++;
      try {
        if (!await task() || !await refresh()) return false;
      } finally { saving--; }
      const now = held.peek(key);
      if (sent && now) hold(key, difference(sent, now));
      return true;
    },
  };
}

// A form shows the saved values with the person's unsaved changes on top. A new snapshot moves only the fields they left alone.
export function edits<T extends object>() {
  const store = drafts<T>();
  return function useEdits(key: string, saved: T) {
    const changes = store.useHeld(key);
    const value: T = useMemo(() => ({ ...saved, ...changes }), [saved, changes]);
    // Another page can save what was typed here, so the edits alone do not say it.
    const changed = useMemo(() => !!changes && JSON.stringify(value) !== JSON.stringify(saved), [value, saved, changes]);
    return {
      value, changed,
      edit: (change: Partial<T>) => store.edit(key, saved, change),
      discard: () => store.hold(key, undefined),
      save: (task: () => Promise<unknown>) => store.save(key, task),
    };
  };
}
