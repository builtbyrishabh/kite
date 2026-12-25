import { useMemo } from "react";
import { unsaved } from "./unsaved.ts";
import { receive } from "./workspace.ts";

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
      edit: (change: Partial<T>) => held.hold(key, { ...held.peek(key), ...change }),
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
