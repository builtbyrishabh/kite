import { useSyncExternalStore } from "react";
import type { Snapshot } from "../core/model.ts";

let current: Snapshot | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function rowKey(row: unknown, index: number) {
  return typeof row === "object" && row !== null && "id" in row ? row.id : index;
}

function reuseRows<T>(before: T[], after: T[]) {
  const earlier = new Map(before.map((row, i) => [rowKey(row, i), row]));
  after.forEach((row, i) => {
    const old = earlier.get(rowKey(row, i));
    if (old !== undefined) after[i] = reuse(old, row);
  });
  return before.length === after.length && after.every((row, i) => row === before[i]);
}

// The bridge copies every record each time. Keep the earlier object wherever its content is the same,
// so that a component showing it has nothing to draw again.
export function reuse<T>(before: T, after: T): T {
  if (typeof before !== "object" || typeof after !== "object" || !before || !after) return after;
  if (Array.isArray(before) || Array.isArray(after)) {
    return Array.isArray(before) && Array.isArray(after) && reuseRows(before, after) ? before : after;
  }
  let same = Object.keys(before).length === Object.keys(after).length;
  for (const key in after) {
    after[key] = reuse(before[key], after[key]);
    if (after[key] !== before[key]) same = false;
  }
  return same ? before : after;
}

export function receive(next: Snapshot) {
  current = current ? reuse(current, next) : next;
  listeners.forEach(listener => listener());
}

export function useSnapshot() {
  return useSyncExternalStore(subscribe, () => current);
}

// Read one part of the workspace. The component is drawn again only when that part changes.
// Select a value that is already there. Filter or combine it in the component.
export function useData<T>(select: (data: Snapshot) => T): T {
  return useSyncExternalStore(subscribe, () => {
    if (!current) throw new Error("Missing workspace.");
    return select(current);
  });
}

// For event handlers, which need the latest records without following every change.
export function latest() {
  if (!current) throw new Error("Missing workspace.");
  return current;
}
