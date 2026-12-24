import type { MemoryMode } from "./types";

export const INDEX_PATH = "MEMORY.md";
export const STATE_PATH = ".dream/state.json";
export const CONFLICTS_DIRECTORY = ".conflicts";
export const MAX_INDEX_LINES = 150;
export const MAX_DAILY_LINES = 40;

export type MemoryFileKind =
  | "index"
  | "topic"
  | "daily"
  | "preference"
  | "state";

export type Denial = { reason: string; action: "restore" | "keep" };

const DAILY_PATH = /^daily\/(\d{4}-\d{2}-\d{2})\.md$/;

export function dailyDate(path: string): string | undefined {
  const date = DAILY_PATH.exec(path)?.[1];
  if (date === undefined) return undefined;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString().startsWith(date) ? date : undefined;
}

export function memoryFileKind(path: string): MemoryFileKind | undefined {
  if (path === INDEX_PATH) return "index";
  if (path === STATE_PATH) return "state";
  if (dailyDate(path) !== undefined) return "daily";
  const [directory, ...rest] = path.split("/");
  const plain = rest.every(
    (segment) =>
      segment !== "" && !segment.startsWith(".") && !/[\\\0]/.test(segment),
  );
  if (rest.length === 0 || !plain || !path.endsWith(".md")) return undefined;
  if (directory === "topics") return "topic";
  if (directory === "preferences") return "preference";
  return undefined;
}

export function countLines(bytes: Uint8Array): number {
  const newlines = bytes.filter((byte) => byte === 0x0a).length;
  const unterminated = bytes.length > 0 && bytes.at(-1) !== 0x0a;
  return newlines + (unterminated ? 1 : 0);
}

export function lineLimit(path: string): number {
  const kind = memoryFileKind(path);
  if (kind === "index") return MAX_INDEX_LINES;
  if (kind === "daily") return MAX_DAILY_LINES;
  return Number.POSITIVE_INFINITY;
}

export function denyEdit(
  path: string,
  bytes: Uint8Array | undefined,
  mode: MemoryMode,
  remainingRemovals: number,
): Denial | undefined {
  const kind = memoryFileKind(path);
  if (kind === "preference") {
    return restore("preferences are changed only by people, in the store");
  }
  if (mode === "standard" && (kind === "state" || kind === "daily")) {
    return restore(
      "daily notes and maintenance state are written only by the dreaming agent",
    );
  }
  if (bytes === undefined) {
    if (mode === "standard" || kind !== "topic") {
      return restore("shared memory files cannot be deleted or renamed away");
    }
    return remainingRemovals > 0
      ? undefined
      : restore("the topic removal budget of this maintenance run is used up");
  }
  const limit = lineLimit(path);
  const lines = countLines(bytes);
  if (lines <= limit) return undefined;
  return {
    reason: `it has ${lines} lines and the limit is ${limit}`,
    action: "keep",
  };
}

function restore(reason: string): Denial {
  return { reason, action: "restore" };
}
