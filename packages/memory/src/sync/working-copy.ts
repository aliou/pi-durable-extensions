import {
  awaitWithContext,
  BACKGROUND_CONTEXT,
  type Context,
} from "@earendil-works/chord/context";
import type { FileChange, FileWatcher } from "@earendil-works/pi-durable/env";
import { getOrThrow } from "@earendil-works/pi-durable/env";
import {
  type DreamRun,
  hashTopics,
  reviewState,
  startRun,
} from "../dreaming/run";
import {
  CONFLICTS_DIRECTORY,
  type Denial,
  denyEdit,
  memoryFileKind,
  STATE_PATH,
} from "../layout";
import type { MemoryMode } from "../types";
import {
  type Conflict,
  comparisonPath,
  describeConflict,
  displayPath,
  writeComparison,
} from "./conflicts";
import { claimDirectory, discardDirectory } from "./directory";
import { RejectionJournal } from "./journal";
import type { KeyedQueue } from "./queue";
import { type FileVersion, isTemporaryPath, type MemoryTree } from "./tree";

const MAX_ATTEMPTS = 5;
const ROOT = "the memory directory";

export type WorkingCopyOptions = {
  local: MemoryTree;
  store: MemoryTree;
  directory: string;
  mode: MemoryMode;
  run: DreamRun | undefined;
  queue: KeyedQueue;
  published: (path: string) => void;
};

export class WorkingCopy {
  readonly local: MemoryTree;
  readonly store: MemoryTree;
  readonly mode: MemoryMode;
  readonly directory: string;
  readonly journal = new RejectionJournal();
  readonly #queue: KeyedQueue;
  readonly #published: (path: string) => void;
  readonly #context = BACKGROUND_CONTEXT;
  readonly #bases = new Map<string, string>();
  readonly #conflicts = new Map<string, Conflict>();
  readonly #failures = new Map<string, string>();
  readonly #held = new Map<string, string>();
  readonly #unlinked = new Set<string>();
  readonly #watchers = new Map<MemoryTree, FileWatcher>();
  readonly #pending = new Set<string>();
  #pendingAll = false;
  #watchFailure: string | undefined;
  #rewatching: Promise<boolean> | undefined;
  #running: Promise<void> | undefined;
  #ready = false;
  #watching = true;
  #run: DreamRun | undefined;

  constructor(options: WorkingCopyOptions) {
    this.local = options.local;
    this.store = options.store;
    this.directory = options.directory;
    this.mode = options.mode;
    this.#run = options.run;
    this.#queue = options.queue;
    this.#published = options.published;
  }

  get run(): DreamRun | undefined {
    return this.#run;
  }

  async open(): Promise<void> {
    await claimDirectory(this.local, this.#context);
    try {
      await this.#watch(this.local);
      await this.#watch(this.store);
      this.#ready = true;
      this.#invalidateAll();
      await this.#settle();
      const failure = this.#failures.get(ROOT);
      if (failure !== undefined) throw new Error(failure);
      if (this.mode === "dreaming") {
        this.#run ??= await startRun(this.store, this.#context);
      }
    } catch (error) {
      this.#ready = false;
      await this.#stopWatching();
      throw error;
    }
  }

  async checkpoint(context: Context): Promise<void> {
    await awaitWithContext(this.#checkpoint(), context);
  }

  async close(): Promise<void> {
    await this.#checkpoint();
    this.#watching = false;
    try {
      await this.#stopWatching();
      await this.#checkpoint();
      this.#requireSettled();
      this.#ready = false;
    } catch (error) {
      this.#watching = true;
      await this.#checkpoint();
      throw error;
    }
  }

  async discard(): Promise<void> {
    await discardDirectory(this.local, this.#context);
  }

  unsettledPaths(): string[] {
    const paths = new Set([
      ...this.#conflicts.keys(),
      ...this.#failures.keys(),
      ...this.#held.keys(),
    ]);
    return [...paths].sort();
  }

  invalidate(path: string): void {
    this.#pending.add(path);
    this.#wake();
  }

  async displayPath(path: string, context: Context): Promise<string> {
    return displayPath(this.local, this.directory, path, context);
  }

  #requireSettled(): void {
    const unsettled = this.unsettledPaths();
    if (unsettled.length === 0) return;
    const details = unsettled.map((path) => {
      const failure = this.#failures.get(path);
      if (failure !== undefined) return `${path}: ${failure}`;
      return this.#conflicts.has(path)
        ? `${path}: conflicts with the stored version`
        : `${path}: exceeds the line limit`;
    });
    throw new Error(
      `Working copy ${this.directory} has unsynchronized changes: ${details.join("; ")}`,
    );
  }

  async #watch(tree: MemoryTree): Promise<void> {
    const targets = await tree.watchTargets(this.#context);
    const watcher = await tree.fs.watch(
      targets,
      (change) => this.#onChange(tree, change),
      this.#context,
    );
    this.#watchers.set(tree, getOrThrow(watcher));
  }

  async #stopWatching(): Promise<void> {
    await this.#rewatching;
    for (const [tree, watcher] of this.#watchers) {
      await watcher.stop(this.#context);
      this.#watchers.delete(tree);
    }
  }

  #onChange(tree: MemoryTree, change: FileChange): void {
    if (!this.#watching) return;
    if (change.kind === "failed") {
      this.#watchers.delete(tree);
      this.#reportWatchFailure(change.error);
    }
    if (change.kind !== "paths") {
      this.#invalidateAll();
      return;
    }
    for (const changed of change.paths) {
      const path = tree.relative(changed);
      if (path !== undefined && isTemporaryPath(path)) continue;
      if (path !== undefined && memoryFileKind(path) !== undefined) {
        this.#pending.add(path);
      } else {
        this.#pendingAll = true;
      }
    }
    this.#wake();
  }

  #invalidateAll(): void {
    this.#pendingAll = true;
    this.#wake();
  }

  #wake(): void {
    if (!this.#ready || this.#running !== undefined) return;
    this.#running = this.#synchronizePending().finally(() => {
      this.#running = undefined;
      if (this.#pendingAll || this.#pending.size > 0) this.#wake();
    });
  }

  async #settle(): Promise<void> {
    while (this.#running !== undefined) await this.#running;
  }

  async #synchronizePending(): Promise<void> {
    await Promise.resolve();
    while (this.#pendingAll || this.#pending.size > 0) {
      const paths = await this.#takePending();
      for (const path of paths) await this.#synchronize(path);
    }
  }

  async #takePending(): Promise<string[]> {
    const paths = new Set(this.#pending);
    const all = this.#pendingAll;
    this.#pending.clear();
    this.#pendingAll = false;
    if (all) {
      try {
        for (const path of await this.#allPaths()) paths.add(path);
        this.#failures.delete(ROOT);
      } catch (error) {
        this.#fail(ROOT, error);
      }
    }
    if (!paths.delete(STATE_PATH)) return [...paths].sort();
    for (const path of this.#run?.selected ?? []) paths.add(path);
    return [...paths].sort().concat(STATE_PATH);
  }

  async #allPaths(): Promise<string[]> {
    const local = await this.#listLocal();
    const stored = await this.store.list(this.#context);
    const links = stored.links.filter(
      (path) => memoryFileKind(path) !== undefined,
    );
    return [
      ...local,
      ...stored.paths,
      ...links,
      ...this.#bases.keys(),
      ...this.#conflicts.keys(),
    ];
  }

  async #listLocal(): Promise<string[]> {
    const { paths, links } = await this.local.list(this.#context);
    for (const link of links) {
      await this.local.remove(link, this.#context);
      for (const path of this.#bases.keys()) {
        if (path === link || path.startsWith(`${link}/`)) {
          this.#unlinked.add(path);
          this.#pending.add(path);
        }
      }
      this.#reject(
        link,
        "symbolic links are not allowed in shared memory",
        "The link was removed.",
      );
    }
    return paths;
  }

  async #checkpoint(): Promise<void> {
    await this.#settle();
    this.#rewatching ??= this.#rewatch().finally(() => {
      this.#rewatching = undefined;
    });
    const covered = await this.#rewatching;
    if (!covered || this.#failures.has(ROOT)) this.#pendingAll = true;
    try {
      const changed = await this.#changedLocally();
      for (const path of changed) this.#pending.add(path);
    } catch (error) {
      this.#fail(ROOT, error);
      this.#pendingAll = true;
    }
    this.#wake();
    await this.#settle();
  }

  async #rewatch(): Promise<boolean> {
    if (!this.#watching) return true;
    const missing = [this.local, this.store].filter(
      (tree) => !this.#watchers.has(tree),
    );
    if (missing.length === 0) return true;
    try {
      for (const tree of missing) await this.#watch(tree);
      this.#watchFailure = undefined;
    } catch (error) {
      this.#reportWatchFailure(error);
    }
    return false;
  }

  #reportWatchFailure(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (this.#watchFailure === message) return;
    this.#watchFailure = message;
    this.journal.add(ROOT, message, [
      `Watching for changes stopped: ${message}.`,
      "Files are compared at every command until watching resumes.",
    ]);
  }

  async #changedLocally(): Promise<Set<string>> {
    const changed = new Set([
      ...this.#conflicts.keys(),
      ...this.#failures.keys(),
    ]);
    changed.delete(ROOT);
    const paths = await this.#listLocal();
    const candidates = new Set([...paths, ...this.#bases.keys()]);
    for (const path of candidates) {
      if (changed.has(path)) continue;
      try {
        const version = await this.local.read(path, this.#context);
        if (version?.hash !== this.#bases.get(path)) changed.add(path);
      } catch {
        changed.add(path);
      }
    }
    return changed;
  }

  async #exclusive<T>(path: string, work: () => Promise<T>): Promise<T> {
    return this.#queue.run(`${this.store.namespace}:${path}`, work);
  }

  async #synchronize(path: string): Promise<void> {
    if (memoryFileKind(path) === undefined) return;
    try {
      await this.#exclusive(path, () => this.#reconcile(path));
      this.#failures.delete(path);
    } catch (error) {
      this.#fail(path, error);
    }
  }

  async #reconcile(path: string): Promise<void> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const local = await this.local.read(path, this.#context);
      const stored = await this.store.read(path, this.#context);
      const settled = await this.#reconcileVersions(path, local, stored);
      if (settled) return;
    }
    throw new Error("the file kept changing during synchronization");
  }

  async #reconcileVersions(
    path: string,
    local: FileVersion | undefined,
    stored: FileVersion | undefined,
  ): Promise<boolean> {
    if (local?.hash === stored?.hash) {
      await this.#settlePath(path, stored);
      return true;
    }
    const conflict = this.#conflicts.get(path);
    if (conflict !== undefined) {
      return this.#resolve(path, conflict, local, stored);
    }
    const base = this.#bases.get(path);
    if (local?.hash === base) return this.#pull(path, local, stored);
    if (local === undefined && this.#unlinked.has(path)) {
      return this.#pull(path, local, stored);
    }
    const denial = this.#denyEdit(path, local);
    const moved = stored?.hash !== base;
    const removable = memoryFileKind(path) === "topic" && local === undefined;
    if (denial?.action === "restore" && !(moved && removable)) {
      return this.#restore(path, local, stored, denial);
    }
    if (moved) {
      await this.#openConflict(path, local, stored);
      return true;
    }
    return this.#publish(path, local, stored, denial);
  }

  #denyEdit(path: string, local: FileVersion | undefined): Denial | undefined {
    const remaining = this.#run?.remainingRemovals ?? 0;
    return denyEdit(path, local?.bytes, this.mode, remaining);
  }

  async #resolve(
    path: string,
    conflict: Conflict,
    local: FileVersion | undefined,
    stored: FileVersion | undefined,
  ): Promise<boolean> {
    await writeComparison(this.local, path, conflict, this.#context);
    if (local?.hash === conflict.local) return true;
    const denial = this.#denyEdit(path, local);
    if (denial?.action === "restore") {
      return this.#restore(path, local, stored, denial);
    }
    if (stored?.hash !== conflict.stored?.hash) {
      await this.#openConflict(path, local, stored);
      return true;
    }
    return this.#publish(path, local, stored, denial);
  }

  async #pull(
    path: string,
    local: FileVersion | undefined,
    stored: FileVersion | undefined,
  ): Promise<boolean> {
    const replaced = await this.local.replace(
      path,
      stored,
      local?.hash,
      this.#context,
    );
    if (replaced) await this.#settlePath(path, stored);
    return replaced;
  }

  async #publish(
    path: string,
    local: FileVersion | undefined,
    stored: FileVersion | undefined,
    denial: Denial | undefined,
  ): Promise<boolean> {
    if (denial !== undefined) {
      this.#hold(path, local, denial);
      return true;
    }
    if (path === STATE_PATH && local !== undefined) {
      return this.#publishState(local, stored);
    }
    const replaced = await this.store.replace(
      path,
      local,
      stored?.hash,
      this.#context,
    );
    if (!replaced) return false;
    this.#published(path);
    if (this.#run !== undefined && local === undefined) {
      this.#run.remainingRemovals -= 1;
    }
    this.#run?.reviewed.set(path, local?.hash);
    await this.#settlePath(path, local);
    const current = await this.local.read(path, this.#context);
    if (current?.hash !== local?.hash) this.#pending.add(path);
    return true;
  }

  async #publishState(
    local: FileVersion,
    stored: FileVersion | undefined,
  ): Promise<boolean> {
    if (this.#run === undefined) {
      throw new Error("maintenance has not started");
    }
    const review = reviewState(
      this.#run,
      local,
      stored,
      await hashTopics(this.store, this.#context),
      this.unsettledPaths(),
    );
    if (!review.accepted) {
      const denial: Denial = { reason: review.reason, action: "restore" };
      return this.#restore(STATE_PATH, local, stored, denial);
    }
    const { next } = review;
    const replaced = await this.store.replace(
      STATE_PATH,
      next,
      stored?.hash,
      this.#context,
    );
    if (!replaced) return false;
    this.#published(STATE_PATH);
    await this.#settlePath(STATE_PATH, next);
    const applied = await this.local.replace(
      STATE_PATH,
      next,
      local.hash,
      this.#context,
    );
    if (!applied) this.#pending.add(STATE_PATH);
    return true;
  }

  async #restore(
    path: string,
    local: FileVersion | undefined,
    stored: FileVersion | undefined,
    denial: Denial,
  ): Promise<boolean> {
    const restored = await this.#pull(path, local, stored);
    if (!restored) return false;
    this.#reject(
      path,
      denial.reason,
      stored === undefined
        ? "The file was removed from your working copy."
        : "The stored version was restored.",
    );
    return true;
  }

  #hold(path: string, local: FileVersion | undefined, denial: Denial): void {
    const hash = local?.hash ?? "";
    if (this.#held.get(path) === hash) return;
    this.#held.set(path, hash);
    this.#reject(
      path,
      denial.reason,
      "Your edits are preserved. Shorten the working file and save it to retry synchronization.",
    );
  }

  #reject(path: string, reason: string, consequence: string): void {
    this.journal.add(path, reason, [
      `The edit was rejected: ${reason}.`,
      consequence,
    ]);
  }

  #fail(path: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    if (this.#failures.get(path) === message) return;
    this.#failures.set(path, message);
    this.journal.add(path, message, [
      `Synchronization could not finish: ${message}.`,
      "Working files are preserved and synchronization is retried automatically.",
    ]);
  }

  async #openConflict(
    path: string,
    local: FileVersion | undefined,
    stored: FileVersion | undefined,
  ): Promise<void> {
    const conflict: Conflict = { local: local?.hash, stored };
    this.#conflicts.set(path, conflict);
    this.#held.delete(path);
    await writeComparison(this.local, path, conflict, this.#context);
    await this.#reportConflict(path, conflict);
  }

  async #reportConflict(path: string, conflict: Conflict): Promise<void> {
    const lines = await describeConflict(
      this.local,
      this.directory,
      path,
      conflict,
      this.#context,
    );
    this.journal.add(path, lines.slice(-2).join(" "), lines);
  }

  async #settlePath(
    path: string,
    version: FileVersion | undefined,
  ): Promise<void> {
    if (this.#conflicts.has(path)) {
      await this.local.remove(comparisonPath(path), this.#context);
      this.#conflicts.delete(path);
      this.#run?.reviewed.set(path, version?.hash);
      if (this.#conflicts.size === 0) {
        await this.local.remove(CONFLICTS_DIRECTORY, this.#context, true);
      }
    }
    this.#unlinked.delete(path);
    this.#held.delete(path);
    if (version === undefined) this.#bases.delete(path);
    else this.#bases.set(path, version.hash);
  }
}
