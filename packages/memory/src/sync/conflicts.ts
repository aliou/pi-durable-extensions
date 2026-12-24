import type { Context } from "@earendil-works/chord/context";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import { CONFLICTS_DIRECTORY } from "../layout";
import type { FileVersion, MemoryTree } from "./tree";

export type Conflict = {
  local: string | undefined;
  stored: FileVersion | undefined;
};

export function comparisonPath(path: string): string {
  return `${CONFLICTS_DIRECTORY}/${path}`;
}

export async function writeComparison(
  tree: MemoryTree,
  path: string,
  conflict: Conflict,
  context: Context,
): Promise<void> {
  const target = comparisonPath(path);
  const current = await tree.read(target, context);
  if (current?.hash === conflict.stored?.hash) return;
  await tree.replace(target, conflict.stored, current?.hash, context);
}

export function shellQuote(path: string): string {
  if (/^[\w@%+=:,./-]+$/.test(path)) return path;
  return `'${path.replaceAll("'", "'\\''")}'`;
}

export async function describeConflict(
  tree: MemoryTree,
  directory: string,
  path: string,
  conflict: Conflict,
  context: Context,
): Promise<string[]> {
  const working = await displayPath(tree, directory, path, context);
  const comparison = await displayPath(
    tree,
    directory,
    comparisonPath(path),
    context,
  );
  const left =
    conflict.stored === undefined ? "/dev/null" : shellQuote(comparison);
  const right =
    conflict.local === undefined ? "/dev/null" : shellQuote(working);
  const lines = ["Your edits are preserved."];
  if (conflict.stored === undefined) {
    lines.push("The file does not exist in the store.");
  }
  if (conflict.local === undefined) {
    lines.push("Your working copy deleted the file, but the store changed it.");
  }
  lines.push(
    "Compare the stored version with your working file:",
    `diff -u ${left} ${right}`,
    conflict.local === undefined
      ? `Recreate ${shellQuote(working)} with the merged content to retry synchronization.`
      : "Merge into the working file and save it to retry synchronization.",
  );
  return lines;
}

export async function displayPath(
  tree: MemoryTree,
  directory: string,
  path: string,
  context: Context,
): Promise<string> {
  const joined = await tree.fs.joinPath(
    [directory, ...path.split("/")],
    context,
  );
  return getOrThrow(joined);
}
