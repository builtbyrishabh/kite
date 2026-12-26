import { useSyncExternalStore } from "react";
import type { API } from "../core/commands.ts";
import { complete, type Update } from "../core/update.ts";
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

export function reuse<T>(before: T, after: T): T {
  if (before === after) return before;
  if (typeof before !== "object" || typeof after !== "object" || !before || !after) return after;
  if (Array.isArray(before) || Array.isArray(after)) {
    return Array.isArray(before) && Array.isArray(after) && reuseRows(before, after) ? before : after;
  }
  let same = Object.keys(before).length === Object.keys(after).length;
  for (const key in after) {
    after[key] = reuse(before[key], after[key]);
    if (!Object.hasOwn(before, key) || after[key] !== before[key]) same = false;
  }
  return same ? before : after;
}

type Feed = Pick<API, "onChange"> & { snapshot(have?: number): Promise<Update> };

let request: (() => Promise<Snapshot | undefined>) | undefined;

// A form must see the saved values before it releases its local edits.
export async function refresh() {
  return request?.();
}

export function follow(kite: Feed, report: (failed: boolean) => void) {
  let version: number | undefined;
  let active = true, again = false;
  let pending: Promise<Snapshot | undefined> | undefined;
  function schedule() {
    if (pending) again = true;
    return pending ??= read();
  }
  async function read() {
    let held = current, retry = true;
    do {
      again = false;
      try {
        const update = await kite.snapshot(version);
        if (!active) return;
        held = complete(update, held);
        retry = true;
        version = update.version;
        if (!again) {
          current = current ? reuse(current, held) : held;
          listeners.forEach(listener => listener());
          report(false);
        }
      } catch {
        if (!active) return;
        version = undefined;
        if (retry) again = true;
        else report(true);
        retry = false;
      }
    } while (again && active);
    pending = undefined;
    return version === undefined ? undefined : current;
  }
  request = schedule;
  const off = kite.onChange(schedule);
  void schedule();
  return () => { active = false; request = undefined; off(); };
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
