import { createHash, randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import {
  type FileSystem,
  getOrThrow,
  type WatchTarget,
} from "@earendil-works/pi-durable/env";
import { INDEX_PATH, memoryFileKind, STATE_PATH } from "../layout";

export type FileVersion = { bytes: Uint8Array; hash: string };

export type TreeListing = { paths: string[]; links: string[] };

const CHUNK_SIZE = 1_048_576;
const TEMPORARY_PREFIX = ".memory-";
const TEMPORARY_SUFFIX = ".tmp";
const STATE_DIRECTORY = ".dream";
const DIRECTORIES = ["topics", "daily", "preferences"];

export function versionOf(bytes: Uint8Array): FileVersion {
  return { bytes, hash: createHash("sha256").update(bytes).digest("hex") };
}

export function isWithin(path: string, root: string): boolean {
  if (path === root) return true;
  if (!path.startsWith(root)) return false;
  return /[\\/]$/.test(root) || /^[\\/]/.test(path.slice(root.length));
}

export async function canonicalRoot(
  fs: FileSystem,
  path: string,
  context: Context,
): Promise<string> {
  const absolute = await fs.absolutePath(path, context);
  const missing: string[] = [];
  let current = getOrThrow(absolute);
  while (true) {
    const canonical = await fs.canonicalPath(current, context);
    if (canonical.ok) {
      const joined = await fs.joinPath([canonical.value, ...missing], context);
      return getOrThrow(joined);
    }
    if (canonical.error.code !== "not_found") throw canonical.error;
    const joined = await fs.joinPath([current, ".."], context);
    const parent = getOrThrow(joined);
    if (parent === current) throw canonical.error;
    missing.unshift(current.slice(parent.length).replace(/^[\\/]+/, ""));
    current = parent;
  }
}

export class MemoryTree {
  constructor(
    readonly fs: FileSystem,
    readonly root: string,
  ) {}

  get namespace(): string {
    return JSON.stringify([this.fs.id, this.root]);
  }

  async absolute(path: string, context: Context): Promise<string> {
    const joined = await this.fs.joinPath(
      [this.root, ...path.split("/").filter((segment) => segment !== "")],
      context,
    );
    return getOrThrow(joined);
  }

  relative(path: string): string | undefined {
    if (!isWithin(path, this.root)) return undefined;
    return path
      .slice(this.root.length)
      .replaceAll("\\", "/")
      .replace(/^\/+/, "");
  }

  async watchTargets(context: Context): Promise<WatchTarget[]> {
    const targets: WatchTarget[] = [];
    for (const path of [INDEX_PATH, STATE_PATH, ...DIRECTORIES]) {
      const absolute = await this.absolute(path, context);
      targets.push({ path: absolute, recursive: DIRECTORIES.includes(path) });
    }
    return targets;
  }

  async list(context: Context): Promise<TreeListing> {
    const listing: TreeListing = { paths: [], links: [] };
    for (const path of [INDEX_PATH, STATE_DIRECTORY, ...DIRECTORIES]) {
      await this.#collect(path, listing, context);
    }
    listing.paths.sort();
    return listing;
  }

  async #collect(
    path: string,
    listing: TreeListing,
    context: Context,
  ): Promise<void> {
    const absolute = await this.absolute(path, context);
    const info = await this.fs.fileInfo(absolute, context);
    if (!info.ok) {
      if (isMissing(info.error.code)) return;
      throw info.error;
    }
    if (info.value.kind === "symlink") {
      listing.links.push(path);
      return;
    }
    if (memoryFileKind(path) !== undefined) listing.paths.push(path);
    if (info.value.kind === "file") return;
    const entries = await this.fs.listDir(absolute, context);
    if (!entries.ok) {
      if (isMissing(entries.error.code)) return;
      throw entries.error;
    }
    for (const entry of entries.value) {
      const child = `${path}/${entry.name}`;
      const listed =
        path === STATE_DIRECTORY
          ? child === STATE_PATH
          : !entry.name.startsWith(".");
      if (listed) await this.#collect(child, listing, context);
    }
  }

  async read(path: string, context: Context): Promise<FileVersion | undefined> {
    const contained = await this.#containsParent(path, context);
    if (!contained) return undefined;
    const absolute = await this.absolute(path, context);
    const opened = await this.fs.openBinaryReader(
      absolute,
      { noFollow: true },
      context,
    );
    if (!opened.ok) {
      if (isMissing(opened.error.code)) return undefined;
      throw opened.error;
    }
    const reader = opened.value;
    try {
      const chunks: Uint8Array[] = [];
      let offset = 0;
      while (true) {
        const chunk = await reader.read(offset, CHUNK_SIZE, context);
        const bytes = getOrThrow(chunk);
        if (bytes.length === 0) break;
        chunks.push(bytes);
        offset += bytes.length;
      }
      return versionOf(new Uint8Array(Buffer.concat(chunks)));
    } finally {
      await reader.close(context);
    }
  }

  async replace(
    path: string,
    next: FileVersion | undefined,
    expected: string | undefined,
    context: Context,
  ): Promise<boolean> {
    if (next === undefined) {
      const current = await this.read(path, context);
      if (current?.hash !== expected) return false;
      if (current !== undefined) await this.remove(path, context);
      return true;
    }
    const temporary = await this.#stage(path, next.bytes, context);
    let current: FileVersion | undefined;
    try {
      current = await this.read(path, context);
    } catch (error) {
      await this.fs.remove(temporary, { force: true }, context);
      throw error;
    }
    if (current?.hash !== expected) {
      await this.fs.remove(temporary, { force: true }, context);
      return false;
    }
    await this.#commit(temporary, path, context);
    return true;
  }

  async remove(
    path: string,
    context: Context,
    recursive = false,
  ): Promise<void> {
    const contained = await this.#containsParent(path, context);
    if (!contained) return;
    const absolute = await this.absolute(path, context);
    const removed = await this.fs.remove(
      absolute,
      { force: true, recursive },
      context,
    );
    getOrThrow(removed);
  }

  async #stage(
    path: string,
    bytes: Uint8Array,
    context: Context,
  ): Promise<string> {
    const parent = path.split("/").slice(0, -1);
    await this.#containsParent(path, context);
    const directory = await this.absolute(parent.join("/"), context);
    const created = await this.fs.createDir(
      directory,
      { recursive: true },
      context,
    );
    getOrThrow(created);
    await this.#containsParent(path, context);
    const name = `${TEMPORARY_PREFIX}${randomUUID()}${TEMPORARY_SUFFIX}`;
    const joined = await this.fs.joinPath([directory, name], context);
    const temporary = getOrThrow(joined);
    const written = await this.fs.writeFile(temporary, bytes, context);
    if (!written.ok) {
      await this.fs.remove(temporary, { force: true }, context);
      throw written.error;
    }
    return temporary;
  }

  async #commit(
    temporary: string,
    path: string,
    context: Context,
  ): Promise<void> {
    const absolute = await this.absolute(path, context);
    const renamed = await this.fs.renameFile(temporary, absolute, context);
    if (renamed.ok) return;
    await this.fs.remove(temporary, { force: true }, context);
    throw renamed.error;
  }

  async #containsParent(path: string, context: Context): Promise<boolean> {
    const parents = path.split("/").slice(0, -1);
    for (let depth = parents.length; depth >= 0; depth--) {
      const directory = parents.slice(0, depth).join("/");
      const expected = await this.absolute(directory, context);
      const canonical = await this.fs.canonicalPath(expected, context);
      if (canonical.ok) {
        if (canonical.value === expected) return depth === parents.length;
        throw new Error(`${path} is reached through a symbolic link`);
      }
      if (!isMissing(canonical.error.code)) throw canonical.error;
    }
    return false;
  }
}

export function isTemporaryPath(path: string): boolean {
  const name = path.split("/").at(-1) ?? "";
  return name.startsWith(TEMPORARY_PREFIX) && name.endsWith(TEMPORARY_SUFFIX);
}

function isMissing(code: string): boolean {
  return code === "not_found" || code === "not_directory";
}
