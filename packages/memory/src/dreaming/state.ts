import {
  compile,
  map,
  nullable,
  obj,
  opt,
  type Static,
  str,
} from "@earendil-works/pi-schema";
import { memoryFileKind, STATE_PATH } from "../layout";
import { type FileVersion, versionOf } from "../sync/tree";

const Timestamp = str({
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z$",
});

const DreamState = obj({
  lastRun: nullable(Timestamp),
  checked: map(Timestamp),
  unverified: map(Timestamp),
  inventory: opt(map(str())),
});

export type DreamState = Static<typeof DreamState>;

const stateValidator = compile(DreamState);

export function readState(file: FileVersion | undefined): DreamState {
  if (file === undefined) return { lastRun: null, checked: {}, unverified: {} };
  const result = stateValidator.validate(parseJson(file.bytes));
  if (!result.ok) {
    const [error] = result.errors;
    throw new Error(
      `${STATE_PATH} is invalid at ${error?.path || "/"}: ${error?.message}`,
    );
  }
  const { lastRun, checked, unverified, inventory = {} } = result.value;
  for (const record of [checked, unverified, inventory]) {
    const other = Object.keys(record).find(
      (path) => memoryFileKind(path) !== "topic",
    );
    if (other !== undefined) {
      throw new Error(`${STATE_PATH} names ${other}, which is no topic file`);
    }
  }
  const dates = [
    lastRun,
    ...Object.values(checked),
    ...Object.values(unverified),
  ];
  const impossible = dates.find((date) => date !== null && !isRealDate(date));
  if (impossible !== undefined) {
    throw new Error(`${STATE_PATH} has the impossible date ${impossible}`);
  }
  return result.value;
}

export function serializeState(state: DreamState): FileVersion {
  const text = `${JSON.stringify(state, null, 2)}\n`;
  return versionOf(new TextEncoder().encode(text));
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    throw new Error(`${STATE_PATH} is not valid JSON`, { cause: error });
  }
}

function isRealDate(date: string): boolean {
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().startsWith(date.slice(0, 19));
}
