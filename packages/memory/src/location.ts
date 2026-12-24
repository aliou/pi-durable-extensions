import type { Context } from "@earendil-works/chord/context";
import { type ExecutionEnv, getOrThrow } from "@earendil-works/pi-durable/env";
import { canonicalRoot, isWithin, MemoryTree } from "./sync/tree";
import type { MemorySettings, MemoryTarget } from "./types";

export type CopyLocation = {
  local: MemoryTree;
  store: MemoryTree;
  directory: string;
};

const UNSAFE_CHARACTERS = /[\\/:\p{Cc}]/u;

export async function locateCopy(
  { conversationId, env }: MemoryTarget,
  { store: fs, directory, workingCopyId }: MemorySettings,
  context: Context,
): Promise<CopyLocation> {
  const id = workingCopyId ?? String(conversationId);
  if (id === "" || id.startsWith(".") || UNSAFE_CHARACTERS.test(id)) {
    throw new Error(
      `Working copy id ${JSON.stringify(id)} must be a single directory name that does not start with a dot`,
    );
  }
  const absolute = await env.absolutePath(directory, context);
  if (getOrThrow(absolute) !== directory) {
    throw new Error(
      `Memory directory ${directory} must be a normalized absolute path`,
    );
  }
  const localRoot = await canonicalRoot(env, directory, context);
  const projectRoot = await canonicalRoot(env, env.cwd, context);
  if (isWithin(projectRoot, localRoot)) {
    throw new Error(
      `Memory directory ${directory} must not contain the working directory ${env.cwd}`,
    );
  }
  const storeRoot = await canonicalRoot(fs, fs.cwd, context);
  const overlaps =
    isWithin(localRoot, storeRoot) || isWithin(storeRoot, localRoot);
  if (env.id === fs.id && overlaps) {
    throw new Error(
      `Memory directory ${directory} overlaps the store at ${storeRoot}`,
    );
  }
  const displayed = await env.joinPath([directory, id], context);
  const copyRoot = await copyDirectory(env, localRoot, id, context);
  return {
    local: new MemoryTree(env, copyRoot),
    store: new MemoryTree(fs, storeRoot),
    directory: getOrThrow(displayed),
  };
}

async function copyDirectory(
  env: ExecutionEnv,
  root: string,
  id: string,
  context: Context,
): Promise<string> {
  const joined = await env.joinPath([root, id], context);
  const path = getOrThrow(joined);
  const info = await env.fileInfo(path, context);
  if (!info.ok) {
    if (info.error.code !== "not_found") throw info.error;
    const created = await env.createDir(path, { recursive: true }, context);
    getOrThrow(created);
  } else if (info.value.kind !== "directory") {
    throw new Error(`Working copy ${path} must be a plain directory`);
  }
  const canonical = await env.canonicalPath(path, context);
  const copyRoot = getOrThrow(canonical);
  const parent = await env.joinPath([copyRoot, ".."], context);
  if (getOrThrow(parent) !== root) {
    throw new Error(`Working copy ${path} must be a plain directory`);
  }
  return copyRoot;
}
