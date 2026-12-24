import type { Context } from "@earendil-works/chord/context";
import { type FileInfo, getOrThrow } from "@earendil-works/pi-durable/env";
import type { MemoryTree } from "./tree";

const OWNER_MARKER = ".working-copy";

export async function claimDirectory(
  tree: MemoryTree,
  context: Context,
): Promise<void> {
  const created = await tree.fs.createDir(
    tree.root,
    { recursive: true },
    context,
  );
  getOrThrow(created);
  const entries = await listPlainDirectory(tree, context);
  const owned = entries.some(
    ({ name, kind }) => name === OWNER_MARKER && kind === "file",
  );
  if (entries.length > 0 && !owned) {
    throw new Error(
      `Working copy ${tree.root} already contains files that memory did not create`,
    );
  }
  if (!owned) {
    const marker = await tree.absolute(OWNER_MARKER, context);
    const written = await tree.fs.writeFile(marker, "", context);
    getOrThrow(written);
  }
  await removeEntries(tree, entries, context);
}

export async function discardDirectory(
  tree: MemoryTree,
  context: Context,
): Promise<void> {
  const entries = await listPlainDirectory(tree, context);
  await removeEntries(tree, entries, context);
  await tree.remove("", context, true);
}

async function listPlainDirectory(
  tree: MemoryTree,
  context: Context,
): Promise<FileInfo[]> {
  const canonical = await tree.fs.canonicalPath(tree.root, context);
  if (getOrThrow(canonical) !== tree.root) {
    throw new Error(`Working copy ${tree.root} was replaced by a link`);
  }
  const entries = await tree.fs.listDir(tree.root, context);
  return getOrThrow(entries);
}

async function removeEntries(
  tree: MemoryTree,
  entries: readonly FileInfo[],
  context: Context,
): Promise<void> {
  for (const { name } of entries) {
    if (name !== OWNER_MARKER) await tree.remove(name, context, true);
  }
}
