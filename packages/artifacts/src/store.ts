import type { Context } from "@earendil-works/chord/context";
import type {
  ConversationId,
  ToolExecutionApi,
} from "@earendil-works/pi-durable";
import {
  type ExecutionEnv,
  type FileSystem,
  getOrThrow,
} from "@earendil-works/pi-durable/env";
import { PrefixedFileSystem } from "./prefixed-file-system";

export type ArtifactsStoreTarget = {
  conversationId: ConversationId;
  env: ExecutionEnv | undefined;
};

export type ArtifactsOptions = {
  store?: (
    target: ArtifactsStoreTarget,
    context: Context,
  ) => FileSystem | Promise<FileSystem>;
};

export type ToolApi = ToolExecutionApi<{ artifact: string; version: number }>;

export async function resolveStore(
  options: ArtifactsOptions,
  api: ToolApi,
  context: Context,
): Promise<FileSystem> {
  if (options.store !== undefined) {
    return options.store(
      { conversationId: api.conversationId, env: api.env },
      context,
    );
  }
  if (api.env === undefined) {
    throw new Error("publish_artifact and fetch_artifact need an environment");
  }
  return new PrefixedFileSystem(api.env);
}

export async function versionPaths(
  store: FileSystem,
  conversationId: ConversationId,
  artifactId: string,
  version: number,
  fileName: string,
  context: Context,
): Promise<{ versionDir: string; bytesPath: string; metaPath: string }> {
  const joinedDir = await store.joinPath(
    [String(conversationId), artifactId, String(version)],
    context,
  );
  const versionDir = getOrThrow(joinedDir);
  const joinedBytes = await store.joinPath([versionDir, fileName], context);
  const bytesPath = getOrThrow(joinedBytes);
  const joinedMeta = await store.joinPath([versionDir, "meta.json"], context);
  const metaPath = getOrThrow(joinedMeta);
  return { versionDir, bytesPath, metaPath };
}
