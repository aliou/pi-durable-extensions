import { isAbsolute, resolve } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import {
  type FileChange,
  type FileSystem,
  getOrThrow,
} from "@earendil-works/pi-durable/env";

export class PrefixedFileSystem implements FileSystem {
  readonly id: string;
  readonly cwd: string;
  declare listFiles?: FileSystem["listFiles"];
  declare openFileSearch?: FileSystem["openFileSearch"];
  private readonly wrapped: FileSystem;

  constructor(wrapped: FileSystem, directory = ".artifacts") {
    this.wrapped = wrapped;
    this.id = wrapped.id;
    this.cwd = isAbsolute(directory)
      ? directory
      : resolve(wrapped.cwd, directory);
    if (wrapped.listFiles !== undefined) {
      const listFiles = wrapped.listFiles.bind(wrapped);
      this.listFiles = async (path, options, context) =>
        listFiles(await this.resolve(path, context), options, context);
    }
    if (wrapped.openFileSearch !== undefined) {
      const openFileSearch = wrapped.openFileSearch.bind(wrapped);
      this.openFileSearch = async (path, options, context) =>
        openFileSearch(await this.resolve(path, context), options, context);
    }
  }

  private async resolve(path: string, context: Context): Promise<string> {
    if (isAbsolute(path)) return path;
    const joined = await this.wrapped.joinPath([this.cwd, path], context);
    return getOrThrow(joined);
  }

  async absolutePath(
    path: string,
    context: Context,
  ): ReturnType<FileSystem["absolutePath"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.absolutePath(resolved, context);
  }

  joinPath(
    parts: string[],
    context: Context,
  ): ReturnType<FileSystem["joinPath"]> {
    return this.wrapped.joinPath(parts, context);
  }

  async readTextFile(
    path: string,
    context: Context,
  ): ReturnType<FileSystem["readTextFile"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.readTextFile(resolved, context);
  }

  async openTextLineReader(
    path: string,
    context: Context,
  ): ReturnType<FileSystem["openTextLineReader"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.openTextLineReader(resolved, context);
  }

  async readTextLines(
    path: string,
    options: { maxLines?: number } | undefined,
    context: Context,
  ): ReturnType<FileSystem["readTextLines"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.readTextLines(resolved, options, context);
  }

  async readBinaryFile(
    path: string,
    context: Context,
  ): ReturnType<FileSystem["readBinaryFile"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.readBinaryFile(resolved, context);
  }

  async openBinaryReader(
    path: string,
    options: { noFollow?: boolean } | undefined,
    context: Context,
  ): ReturnType<FileSystem["openBinaryReader"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.openBinaryReader(resolved, options, context);
  }

  async writeFile(
    path: string,
    content: string | Uint8Array,
    context: Context,
  ): ReturnType<FileSystem["writeFile"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.writeFile(resolved, content, context);
  }

  async appendFile(
    path: string,
    content: string | Uint8Array,
    context: Context,
  ): ReturnType<FileSystem["appendFile"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.appendFile(resolved, content, context);
  }

  async truncateFile(
    path: string,
    size: number,
    context: Context,
  ): ReturnType<FileSystem["truncateFile"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.truncateFile(resolved, size, context);
  }

  async flushFile(
    path: string,
    context: Context,
  ): ReturnType<FileSystem["flushFile"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.flushFile(resolved, context);
  }

  async flushDir(
    path: string,
    context: Context,
  ): ReturnType<FileSystem["flushDir"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.flushDir(resolved, context);
  }

  async renameFile(
    sourcePath: string,
    destinationPath: string,
    context: Context,
  ): ReturnType<FileSystem["renameFile"]> {
    const source = await this.resolve(sourcePath, context);
    const destination = await this.resolve(destinationPath, context);
    return this.wrapped.renameFile(source, destination, context);
  }

  async fileInfo(
    path: string,
    context: Context,
  ): ReturnType<FileSystem["fileInfo"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.fileInfo(resolved, context);
  }

  async listDir(
    path: string,
    context: Context,
  ): ReturnType<FileSystem["listDir"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.listDir(resolved, context);
  }

  async openDirReader(
    path: string,
    context: Context,
  ): ReturnType<FileSystem["openDirReader"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.openDirReader(resolved, context);
  }

  async watch(
    targets: readonly {
      path: string;
      recursive?: boolean;
      exclude?: { hidden?: boolean; names?: readonly string[] };
    }[],
    onChange: (change: FileChange) => void,
    context: Context,
  ): ReturnType<FileSystem["watch"]> {
    const resolved = await Promise.all(
      targets.map(async (target) => ({
        ...target,
        path: await this.resolve(target.path, context),
      })),
    );
    return this.wrapped.watch(resolved, onChange, context);
  }

  async canonicalPath(
    path: string,
    context: Context,
  ): ReturnType<FileSystem["canonicalPath"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.canonicalPath(resolved, context);
  }

  async exists(
    path: string,
    context: Context,
  ): ReturnType<FileSystem["exists"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.exists(resolved, context);
  }

  async createDir(
    path: string,
    options: { recursive?: boolean } | undefined,
    context: Context,
  ): ReturnType<FileSystem["createDir"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.createDir(resolved, options, context);
  }

  async remove(
    path: string,
    options: { recursive?: boolean; force?: boolean } | undefined,
    context: Context,
  ): ReturnType<FileSystem["remove"]> {
    const resolved = await this.resolve(path, context);
    return this.wrapped.remove(resolved, options, context);
  }

  async createTempDir(
    prefix: string | undefined,
    context: Context,
  ): ReturnType<FileSystem["createTempDir"]> {
    return this.wrapped.createTempDir(prefix, context);
  }

  async createTempFile(
    options: { prefix?: string; suffix?: string } | undefined,
    context: Context,
  ): ReturnType<FileSystem["createTempFile"]> {
    return this.wrapped.createTempFile(options, context);
  }

  async cleanup(context: Context): Promise<void> {
    return this.wrapped.cleanup(context);
  }
}
