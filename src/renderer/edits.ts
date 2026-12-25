import { useMemo } from "react";
import { unsaved } from "./unsaved.ts";
import { receive } from "./workspace.ts";

// Only what is new is an edit. A form that also kept what it merely shows would later write that over a newer value.
export function difference<T extends object>(shown: T, change: Partial<T>) {
  const different = { ...change };
  for (const field in different) if (JSON.stringify(different[field]) === JSON.stringify(shown[field])) delete different[field];
  return different;
}

// A form shows the saved values with the person's unsaved changes on top. A new snapshot moves only the
// fields they left alone. Changes outlive the page and are let go only when they are saved or discarded.
export function edits<T extends object>() {
  const held = unsaved<Partial<T>>();
  return function useEdits(key: string, saved: T) {
    const changes = held.useHeld(key);
    const value: T = useMemo(() => ({ ...saved, ...changes }), [saved, changes]);
    const changed = useMemo(() => !!changes && JSON.stringify(value) !== JSON.stringify(saved), [value, saved, changes]);
    return {
      value, changed,
      edit(change: Partial<T>) {
        const before = held.peek(key);
        held.hold(key, { ...before, ...difference({ ...saved, ...before }, change) });
      },
      discard: () => held.hold(key, undefined),
      async save(task: () => Promise<unknown>) {
        const sent = held.peek(key);
        if (!await task()) return false;
        receive(await window.kite.snapshot()); // Show the saved values before the changes go
        if (held.peek(key) === sent) held.hold(key, undefined);
        return true;
      },
    };
  };
}
