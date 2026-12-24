import type { Context } from "@earendil-works/chord/context";
import type { ContextView, ConversationId } from "@earendil-works/pi-durable";
import type { ExecutionEnv, FileSystem } from "@earendil-works/pi-durable/env";

export type MemoryMode = "standard" | "dreaming";

export type MemoryTarget = {
  conversationId: ConversationId;
  env: ExecutionEnv;
};

export type MemorySettings = {
  store: FileSystem;
  directory: string;
  workingCopyId?: string | undefined;
};

export type MemoryOptions = {
  resolve: (
    target: MemoryTarget,
    context: Context,
  ) => MemorySettings | Promise<MemorySettings>;
  view: (
    conversationId: ConversationId,
    context: Context,
  ) => Promise<ContextView>;
};
