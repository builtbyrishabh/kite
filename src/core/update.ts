import type { Snapshot } from "./model.ts";

type Lists = Pick<Snapshot, "jobs" | "prospects">;
export type Update = Omit<Snapshot, keyof Lists> & {
  [L in keyof Lists]: (Lists[L][number] | string)[];
} & { version: number };

export class Updates {
  #version = 0;
  #sent = new WeakSet<object>();

  next(snapshot: Snapshot, have: unknown): Update {
    const previous = have === this.#version ? this.#sent : undefined;
    const sent = new WeakSet<object>();
    function send<T extends { id: string }>(row: T) {
      sent.add(row);
      return previous?.has(row) ? row.id : row;
    }
    const jobs = snapshot.jobs.map(send), prospects = snapshot.prospects.map(send);
    this.#sent = sent;
    return { ...snapshot, jobs, prospects, version: ++this.#version };
  }
}

function restore<T extends { id: string }>(rows: (T | string)[], held?: T[]) {
  const previous = new Map(held?.map(row => [row.id, row]));
  return rows.map(row => {
    if (typeof row !== "string") return row;
    const saved = previous.get(row);
    if (!saved) throw new Error("Missing workspace record.");
    return saved;
  });
}

export function complete({ version, jobs, prospects, ...rest }: Update, held?: Snapshot): Snapshot {
  return { ...rest, jobs: restore(jobs, held?.jobs), prospects: restore(prospects, held?.prospects) };
}
