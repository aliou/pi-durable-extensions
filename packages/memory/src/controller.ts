import {
  awaitWithContext,
  BACKGROUND_CONTEXT,
  type Context,
  withoutAbortSignal,
} from "@earendil-works/chord/context";
import type {
  ConversationId,
  Extension,
  HookApi,
  PromptInput,
} from "@earendil-works/pi-durable";
import type { DreamRun } from "./dreaming/run";
import { type CopyLocation, locateCopy } from "./location";
import { DREAMING_EXTENSION_NAME, MEMORY_EXTENSION_NAME } from "./names";
import type { Rejection } from "./sync/journal";
import { KeyedQueue } from "./sync/queue";
import { isWithin } from "./sync/tree";
import { WorkingCopy } from "./sync/working-copy";
import type {
  MemoryMode,
  MemoryOptions,
  MemorySettings,
  MemoryTarget,
} from "./types";

type Binding = { settings: string; copy: WorkingCopy };

type Preparation = Pick<PromptInput, "conversationId" | "env"> &
  Pick<PromptInput["agent"], "extensions">;

type CallTarget = Pick<HookApi, "conversationId" | "taskId">;

export class MemoryController implements AsyncDisposable {
  readonly view: MemoryOptions["view"];
  readonly #resolve: MemoryOptions["resolve"];
  readonly #writes = new KeyedQueue();
  readonly #transitions = new KeyedQueue();
  readonly #bindings = new Map<ConversationId, Binding>();
  readonly #copies = new Map<string, WorkingCopy>();
  readonly #unready = new Map<ConversationId, string>();
  readonly #active = new Set<Promise<unknown>>();
  #closed = false;
  #closing: Promise<void> | undefined;

  constructor(options: MemoryOptions) {
    this.view = options.view;
    this.#resolve = options.resolve;
  }

  async bind(
    mode: MemoryMode,
    input: Preparation,
    context: Context,
  ): Promise<WorkingCopy> {
    const binding = this.#track(
      this.#transitions.run(conversationKey(input.conversationId), () =>
        this.#bind(mode, input, withoutAbortSignal(context)),
      ),
    );
    return awaitWithContext(binding, context);
  }

  admit(conversationId: ConversationId): void {
    this.#unready.delete(conversationId);
  }

  async startCall(
    mode: MemoryMode,
    { conversationId, taskId }: CallTarget,
    context: Context,
  ): Promise<void> {
    const copy = this.#bindings.get(conversationId)?.copy;
    if (copy?.mode !== mode) {
      throw new Error(
        this.unreadyReason(conversationId) ??
          "the conversation is attached with the other memory extension",
      );
    }
    await this.#track(copy.checkpoint(context));
    copy.journal.startCall(taskId, conversationId);
  }

  async settleCall({ taskId }: CallTarget, context: Context): Promise<number> {
    const copy = [...this.#copies.values()].find(({ journal }) =>
      journal.hasCall(taskId),
    );
    if (copy === undefined) return 0;
    await this.#track(copy.checkpoint(context));
    return copy.journal.finishCall(taskId);
  }

  takeRejections(conversationId: ConversationId): Rejection[] {
    const binding = this.#bindings.get(conversationId);
    return binding?.copy.journal.take(conversationId) ?? [];
  }

  unreadyReason(conversationId: ConversationId): string | undefined {
    const reason = this.#unready.get(conversationId);
    if (reason !== undefined || this.#bindings.has(conversationId)) {
      return reason;
    }
    return "it is prepared before the next model request";
  }

  async release(
    conversationId: ConversationId,
    context: Context,
  ): Promise<void> {
    await awaitWithContext(this.#release(conversationId), context);
  }

  async close(context: Context): Promise<void> {
    this.#closing ??= this.#close().catch((error) => {
      this.#closing = undefined;
      throw error;
    });
    await awaitWithContext(this.#closing, context);
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close(BACKGROUND_CONTEXT);
  }

  async #close(): Promise<void> {
    this.#closed = true;
    while (this.#active.size > 0) await Promise.allSettled([...this.#active]);
    const results = await Promise.allSettled(
      [...this.#bindings.keys()].map((id) => this.#release(id)),
    );
    const errors = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length > 0) {
      throw new AggregateError(
        errors,
        `Memory did not close cleanly: ${errors.map(messageOf).join("; ")}`,
      );
    }
  }

  async #track<T>(work: Promise<T>): Promise<T> {
    this.#active.add(work);
    try {
      return await work;
    } finally {
      this.#active.delete(work);
    }
  }

  #requireOpen(): void {
    if (this.#closed) throw new Error("Shared memory is closed");
  }

  async #bind(
    mode: MemoryMode,
    { conversationId, env, extensions }: Preparation,
    context: Context,
  ): Promise<WorkingCopy> {
    try {
      this.#requireOpen();
      requireSingleMode(extensions);
      if (env === undefined) {
        throw new Error("the conversation has no execution environment");
      }
      const target = { conversationId, env };
      const settings = await this.#resolve(target, context);
      const copy = await this.#attach(mode, target, settings, context);
      this.#unready.set(conversationId, "its briefing could not be prepared");
      return copy;
    } catch (error) {
      this.#unready.set(conversationId, messageOf(error));
      throw error;
    }
  }

  async #attach(
    mode: MemoryMode,
    target: MemoryTarget,
    settings: MemorySettings,
    context: Context,
  ): Promise<WorkingCopy> {
    const { conversationId } = target;
    const key = settingsKey(mode, target, settings);
    const current = this.#bindings.get(conversationId);
    current?.copy.journal.forgetCalls(conversationId);
    if (current?.settings === key) return current.copy;
    const location = await locateCopy(target, settings, context);
    if (current !== undefined) {
      if (isSameCopy(current.copy, mode, location)) {
        current.settings = key;
        return current.copy;
      }
      await this.#detach(conversationId, current.copy);
    }
    const continues =
      current?.copy.store.namespace === location.store.namespace;
    const run = continues ? current?.copy.run : undefined;
    const copy = await this.#transitions.run(copyKey(location), () =>
      this.#join(conversationId, mode, location, run),
    );
    this.#bindings.set(conversationId, { settings: key, copy });
    return copy;
  }

  async #join(
    conversationId: ConversationId,
    mode: MemoryMode,
    location: CopyLocation,
    run: DreamRun | undefined,
  ): Promise<WorkingCopy> {
    const { namespace } = location.local;
    const live = this.#copies.get(namespace);
    if (live !== undefined) {
      if (!isSameCopy(live, mode, location)) {
        throw new Error(
          `Working copy ${location.directory} is in use with another store or extension`,
        );
      }
      live.journal.join(conversationId);
      return live;
    }
    for (const { local, directory } of this.#copies.values()) {
      const nested =
        isWithin(local.root, location.local.root) ||
        isWithin(location.local.root, local.root);
      if (local.fs.id === location.local.fs.id && nested) {
        throw new Error(
          `Working copy ${location.directory} overlaps ${directory}`,
        );
      }
    }
    const copy = new WorkingCopy({
      ...location,
      mode,
      run,
      queue: this.#writes,
      published: (path) => this.#notifySiblings(copy, path),
    });
    copy.journal.join(conversationId);
    this.#copies.set(namespace, copy);
    try {
      await copy.open();
    } catch (error) {
      this.#copies.delete(namespace);
      throw error;
    }
    return copy;
  }

  #notifySiblings(publisher: WorkingCopy, path: string): void {
    for (const copy of this.#copies.values()) {
      const shared = copy.store.namespace === publisher.store.namespace;
      if (shared && copy !== publisher) copy.invalidate(path);
    }
  }

  async #release(conversationId: ConversationId): Promise<void> {
    await this.#transitions.run(conversationKey(conversationId), async () => {
      const binding = this.#bindings.get(conversationId);
      if (binding !== undefined) {
        await this.#detach(conversationId, binding.copy);
      }
      this.#unready.delete(conversationId);
    });
  }

  async #detach(
    conversationId: ConversationId,
    copy: WorkingCopy,
  ): Promise<void> {
    await this.#transitions.run(copyKey(copy), async () => {
      if (copy.journal.conversationCount > 1) {
        copy.journal.leave(conversationId);
        this.#bindings.delete(conversationId);
        return;
      }
      await copy.close();
      this.#copies.delete(copy.local.namespace);
      this.#bindings.delete(conversationId);
      await copy.discard();
    });
  }
}

function requireSingleMode(extensions: readonly Extension[]): void {
  const selected = extensions.filter(
    ({ name }) =>
      name === MEMORY_EXTENSION_NAME || name === DREAMING_EXTENSION_NAME,
  );
  if (selected.length > 1) {
    throw new Error(
      `select either the ${MEMORY_EXTENSION_NAME} or the ${DREAMING_EXTENSION_NAME} extension for an agent, not both`,
    );
  }
}

function isSameCopy(
  copy: WorkingCopy,
  mode: MemoryMode,
  { local, store }: CopyLocation,
): boolean {
  return (
    copy.mode === mode &&
    copy.local.namespace === local.namespace &&
    copy.store.namespace === store.namespace
  );
}

function settingsKey(
  mode: MemoryMode,
  { env }: MemoryTarget,
  { store, directory, workingCopyId }: MemorySettings,
): string {
  return JSON.stringify([
    mode,
    env.id,
    env.cwd,
    store.id,
    store.cwd,
    directory,
    workingCopyId,
  ]);
}

function conversationKey(conversationId: ConversationId): string {
  return `conversation:${conversationId}`;
}

function copyKey({ local }: Pick<CopyLocation, "local">): string {
  return `copy:${local.namespace}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createMemoryController(
  options: MemoryOptions,
): MemoryController {
  return new MemoryController(options);
}
