import type { DreamState } from "./state";

const MAX_SELECTED = 25;
const MIN_REMOVALS = 3;
const REMOVAL_SHARE = 0.15;

export function selectTopics(
  topics: Readonly<Record<string, string>>,
  { checked, unverified, inventory }: DreamState,
): string[] {
  const priority = (path: string): number => {
    if (inventory !== undefined && inventory[path] !== topics[path]) {
      return Number.NEGATIVE_INFINITY;
    }
    return lastAttempt(path, { checked, unverified });
  };
  const ranked = Object.keys(topics).map((path) => ({
    path,
    rank: priority(path),
  }));
  ranked.sort(
    (left, right) =>
      compare(left.rank, right.rank) || compare(left.path, right.path),
  );
  return ranked.slice(0, MAX_SELECTED).map(({ path }) => path);
}

export function lastAttempt(
  path: string,
  { checked, unverified }: Pick<DreamState, "checked" | "unverified">,
): number {
  const attempts = [checked[path], unverified[path]]
    .filter((date) => date !== undefined)
    .map((date) => Date.parse(date));
  return Math.max(-Number.MAX_VALUE, ...attempts);
}

export function removalLimit(topicCount: number): number {
  return Math.max(MIN_REMOVALS, Math.floor(topicCount * REMOVAL_SHARE));
}

function compare<T extends string | number>(left: T, right: T): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
