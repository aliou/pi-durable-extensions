import type { Context } from "@earendil-works/chord/context";
import { memoryFileKind, STATE_PATH } from "../layout";
import type { FileVersion, MemoryTree } from "../sync/tree";
import { lastAttempt, removalLimit, selectTopics } from "./selection";
import { type DreamState, readState, serializeState } from "./state";

type Topics = Record<string, string>;

export type DreamRun = {
  readonly cutoff: string;
  readonly lastRun: string | null;
  readonly selected: readonly string[];
  readonly problem: string | undefined;
  readonly topics: Readonly<Topics>;
  readonly reviewed: Map<string, string | undefined>;
  remainingRemovals: number;
};

export type StateReview =
  | { accepted: true; next: FileVersion }
  | { accepted: false; reason: string };

export async function startRun(
  store: MemoryTree,
  context: Context,
): Promise<DreamRun> {
  const topics = await hashTopics(store, context);
  const { state, problem } = await loadState(store, context);
  return {
    cutoff: new Date().toISOString(),
    lastRun: state.lastRun,
    selected: selectTopics(topics, state),
    problem,
    topics,
    reviewed: new Map(Object.entries(topics)),
    remainingRemovals: removalLimit(Object.keys(topics).length),
  };
}

async function loadState(
  store: MemoryTree,
  context: Context,
): Promise<{ state: DreamState; problem: string | undefined }> {
  const stored = await store.read(STATE_PATH, context);
  try {
    return { state: readState(stored), problem: undefined };
  } catch (error) {
    return { state: readState(undefined), problem: messageOf(error) };
  }
}

export async function hashTopics(
  store: MemoryTree,
  context: Context,
): Promise<Topics> {
  const { paths } = await store.list(context);
  const topics: Topics = {};
  for (const path of paths) {
    if (memoryFileKind(path) !== "topic") continue;
    const file = await store.read(path, context);
    if (file !== undefined) topics[path] = file.hash;
  }
  return topics;
}

export function reviewState(
  run: DreamRun,
  edited: FileVersion,
  stored: FileVersion | undefined,
  topics: Readonly<Topics>,
  unsettled: readonly string[],
): StateReview {
  let before: DreamState;
  let after: DreamState;
  try {
    before = readState(stored);
  } catch (error) {
    const reason = `the stored version cannot be used and is left as it is (${messageOf(error)}); report this instead of replacing it`;
    return { accepted: false, reason };
  }
  try {
    after = readState(edited);
  } catch (error) {
    return { accepted: false, reason: messageOf(error) };
  }
  const attempted = run.selected.filter(
    (path) =>
      path in topics && lastAttempt(path, after) >= Date.parse(run.cutoff),
  );
  const problems = [
    ...lastRunProblems(before, after),
    ...inventoryProblems(before, after),
    ...entryProblems(run, before, after),
    ...lostEntryProblems(before, after, topics),
    ...attempted
      .filter((path) => unsettled.includes(path))
      .map((path) => `${path} has unsynchronized changes`),
  ];
  if (problems.length === 0) {
    for (const path of attempted) {
      if (run.reviewed.get(path) === topics[path]) continue;
      run.reviewed.set(path, topics[path]);
      problems.push(
        `${path} was changed by someone else during this run; read and verify it again, then save the state again`,
      );
    }
  }
  if (problems.length > 0) {
    return { accepted: false, reason: problems.join("; ") };
  }
  const known = before.inventory ?? run.topics;
  const inventory: Topics = {};
  for (const [path, hash] of Object.entries(topics)) {
    const observed = attempted.includes(path) ? hash : known[path];
    if (observed !== undefined) inventory[path] = observed;
  }
  return { accepted: true, next: serializeState({ ...after, inventory }) };
}

function lastRunProblems(before: DreamState, after: DreamState): string[] {
  if (after.lastRun === before.lastRun) return [];
  const previous = before.lastRun ?? new Date(0).toISOString();
  if (after.lastRun !== null && isBetween(after.lastRun, previous)) return [];
  return ["lastRun must not move backwards or into the future"];
}

function inventoryProblems(before: DreamState, after: DreamState): string[] {
  if (after.inventory === undefined) return [];
  const stored = before.inventory ?? {};
  const paths = new Set([
    ...Object.keys(stored),
    ...Object.keys(after.inventory),
  ]);
  const same = [...paths].every(
    (path) => stored[path] === after.inventory?.[path],
  );
  return same
    ? []
    : ["inventory is maintained automatically; leave it unchanged or omit it"];
}

function entryProblems(
  run: DreamRun,
  before: DreamState,
  after: DreamState,
): string[] {
  const problems: string[] = [];
  for (const field of ["checked", "unverified"] as const) {
    for (const [path, date] of Object.entries(after[field])) {
      if (before[field][path] === date) continue;
      if (!run.selected.includes(path)) {
        problems.push(`${path} is not selected for this run`);
      } else if (!isBetween(date, run.cutoff)) {
        problems.push(
          `the ${field} date of ${path} must be the review cutoff ${run.cutoff} or a later time that has passed`,
        );
      }
    }
  }
  return problems;
}

function lostEntryProblems(
  before: DreamState,
  after: DreamState,
  topics: Readonly<Topics>,
): string[] {
  const problems: string[] = [];
  for (const path of Object.keys(topics)) {
    const checked = after.checked[path];
    const unverified = after.unverified[path];
    const succeeded = checked !== undefined && checked !== before.checked[path];
    if (before.checked[path] !== undefined && checked === undefined) {
      problems.push(`keep the previous checked date of ${path}`);
    }
    if (before.unverified[path] !== undefined && unverified === undefined) {
      if (!succeeded) {
        problems.push(`keep ${path} in unverified until a check succeeds`);
      }
    }
    if (succeeded && unverified !== undefined) {
      if (Date.parse(unverified) <= Date.parse(checked)) {
        problems.push(
          `remove ${path} from unverified after a successful check`,
        );
      }
    }
  }
  return problems;
}

function isBetween(date: string, earliest: string): boolean {
  const time = Date.parse(date);
  return time >= Date.parse(earliest) && time <= Date.now();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
