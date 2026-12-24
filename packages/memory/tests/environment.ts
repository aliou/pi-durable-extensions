import type { Context } from "@earendil-works/chord/context";
import {
  type ExecutionEnv,
  err,
  type FileChange,
  FileError,
  type FileInfo,
  type FileSystem,
  ok,
  type Result,
  type WatchTarget,
} from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";

type Listener = (change: FileChange) => void;

export class TestEnvironment extends NodeExecutionEnv {
  override readonly id: string;
  readonly prefix: string;
  readonly directory: string;
  readonly listeners = new Set<Listener>();
  liveWatchers = false;
  failWrites: RegExp | undefined;
  beforeRename: ((destination: string) => Promise<void>) | undefined;
  renames: string[] = [];

  constructor(options: { id: string; prefix: string; directory: string }) {
    super({ cwd: options.prefix });
    this.id = options.id;
    this.prefix = options.prefix;
    this.directory = options.directory;
  }

  real(path: string): string {
    const absolute = path.startsWith("/") ? path : `${this.prefix}/${path}`;
    return absolute === this.prefix || absolute.startsWith(`${this.prefix}/`)
      ? this.directory + absolute.slice(this.prefix.length)
      : absolute;
  }

  virtual(path: string): string {
    return path === this.directory || path.startsWith(`${this.directory}/`)
      ? this.prefix + path.slice(this.directory.length)
      : path;
  }

  emit(change: FileChange): void {
    for (const listener of this.listeners) listener(change);
  }

  changed(...paths: string[]): void {
    this.emit({
      kind: "paths",
      paths: paths.map((path) => `${this.prefix}/${path}`),
    });
  }

  override async absolutePath(path: string, context: Context) {
    const resolved = await super.absolutePath(this.real(path), context);
    return this.#map(resolved);
  }

  override async canonicalPath(path: string, context: Context) {
    const resolved = await super.canonicalPath(this.real(path), context);
    return this.#map(resolved);
  }

  override async fileInfo(path: string, context: Context) {
    const info = await super.fileInfo(this.real(path), context);
    return info.ok ? ok<FileInfo, FileError>(this.#info(info.value)) : info;
  }

  override async listDir(path: string, context: Context) {
    const listed = await super.listDir(this.real(path), context);
    if (!listed.ok) return listed;
    return ok<FileInfo[], FileError>(
      listed.value.map((info) => this.#info(info)),
    );
  }

  override async readTextFile(path: string, context: Context) {
    return super.readTextFile(this.real(path), context);
  }

  override async readBinaryFile(path: string, context: Context) {
    return super.readBinaryFile(this.real(path), context);
  }

  override async openTextLineReader(path: string, context: Context) {
    return super.openTextLineReader(this.real(path), context);
  }

  override async openBinaryReader(
    path: string,
    options: { noFollow?: boolean } | undefined,
    context: Context,
  ) {
    return super.openBinaryReader(this.real(path), options, context);
  }

  override async writeFile(
    path: string,
    content: string | Uint8Array,
    context: Context,
  ) {
    return super.writeFile(this.real(path), content, context);
  }

  override async createDir(
    path: string,
    options: { recursive?: boolean } | undefined,
    context: Context,
  ) {
    return super.createDir(this.real(path), options, context);
  }

  override async remove(
    path: string,
    options: { recursive?: boolean; force?: boolean } | undefined,
    context: Context,
  ) {
    if (this.failWrites?.test(path)) return this.#refused(path);
    return super.remove(this.real(path), options, context);
  }

  override async renameFile(
    source: string,
    destination: string,
    context: Context,
  ) {
    await this.beforeRename?.(destination);
    if (this.failWrites?.test(destination)) return this.#refused(destination);
    this.renames.push(destination);
    return super.renameFile(this.real(source), this.real(destination), context);
  }

  override async exec(
    command: Parameters<ExecutionEnv["exec"]>[0],
    options: Parameters<ExecutionEnv["exec"]>[1],
    context: Context,
  ) {
    const mapped = Array.isArray(command)
      ? command.map((part) => this.real(part))
      : String(command).replaceAll(this.prefix, this.directory);
    const cwd = this.real(options?.cwd ?? this.prefix);
    return super.exec(mapped, { ...options, cwd }, context);
  }

  override async watch(
    targets: readonly WatchTarget[],
    onChange: Listener,
    context: Context,
  ): ReturnType<FileSystem["watch"]> {
    this.listeners.add(onChange);
    const live = this.liveWatchers
      ? await super.watch(
          targets.map((target) => ({
            ...target,
            path: this.real(target.path),
          })),
          (change) =>
            onChange(
              change.kind === "paths"
                ? { ...change, paths: change.paths.map((p) => this.virtual(p)) }
                : change,
            ),
          context,
        )
      : undefined;
    if (live !== undefined && !live.ok) return live;
    return ok({
      mode: "native" as const,
      stop: async (stopContext: Context) => {
        this.listeners.delete(onChange);
        await live?.value.stop(stopContext);
      },
    });
  }

  #info(info: FileInfo): FileInfo {
    return { ...info, path: this.virtual(info.path) };
  }

  #map(result: Result<string, FileError>): Result<string, FileError> {
    return result.ok ? ok(this.virtual(result.value)) : result;
  }

  #refused(path: string): Result<void, FileError> {
    return err(new FileError("unknown", "disk unavailable", path));
  }
}
