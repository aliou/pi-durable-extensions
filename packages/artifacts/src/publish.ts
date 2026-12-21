import { defineTool } from "@earendil-works/pi-durable";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import mime from "mime";
import { copyFile } from "./copy";
import {
  ARTIFACT_ID_MEMO,
  ARTIFACT_VERSION_MEMO,
  PUBLISH_ARTIFACT_TOOL_NAME,
} from "./names";
import { ArtifactsDoc, type ArtifactVersion } from "./state";
import {
  type ArtifactsOptions,
  resolveStore,
  type ToolApi,
  versionPaths,
} from "./store";

const DESCRIPTION = `Publish a file as an artifact: a deliverable the user keeps, such as a report, a page, an image, or a dataset. Write the file first with any tool, then publish it by path. Publishing stores a copy; later edits to the file do not change what was published.

Omit \`artifact\` to create a new artifact. To publish a new version of an artifact that already exists, pass its id as \`artifact\`. Never create a second artifact for a revision of the same deliverable.`;

const PublishParameters = obj({
  path: str({ description: "File in the agent's environment to publish." }),
  artifact: opt(
    str({
      description:
        "Id of an existing artifact. Omitted: create a new artifact.",
    }),
  ),
  title: opt(
    str({
      description:
        "Display title. Defaults to the previous version's title, or the file name for a new artifact.",
    }),
  ),
});

const PublishedVersion = obj({ artifact: str(), version: num() });

export function createPublishArtifactTool(options: ArtifactsOptions) {
  return defineTool({
    name: PUBLISH_ARTIFACT_TOOL_NAME,
    description: DESCRIPTION,
    parameters: PublishParameters,
    structuredOutputSchema: PublishedVersion,
    executionMode: "sequential",
    replay: "safe",
    execute: async (args, api: ToolApi, context) => {
      const env = api.env;
      if (env === undefined) {
        return errorResult("publish_artifact needs an environment");
      }
      const manifest = await api.snapshot(
        ArtifactsDoc,
        api.conversationId,
        context,
      );
      const rememberedId = await api.memo(
        ARTIFACT_ID_MEMO,
        crypto.randomUUID(),
        context,
      );
      const artifactId = args.artifact ?? rememberedId;
      const stored = manifest?.artifacts[artifactId];
      if (args.artifact !== undefined && stored === undefined) {
        return errorResult(`Unknown artifact ${args.artifact}`);
      }
      const replayed = stored?.versions.find(
        (existing) => existing.callId === api.callId,
      );
      if (replayed !== undefined) {
        return publishedResult(artifactId, replayed.version);
      }
      const latest = stored?.versions.at(-1);
      const version = await api.memo(
        ARTIFACT_VERSION_MEMO,
        (latest?.version ?? 0) + 1,
        context,
      );
      const fileName = lastSegment(args.path);
      const mimeType = mime.getType(fileName) ?? "application/octet-stream";
      const store = await resolveStore(options, api, context);
      const paths = await versionPaths(
        store,
        api.conversationId,
        artifactId,
        version,
        fileName,
        context,
      );
      const created = await store.createDir(
        paths.versionDir,
        { recursive: true },
        context,
      );
      if (!created.ok) return errorResult(created.error.message);
      const copied = await copyFile(
        env,
        args.path,
        store,
        paths.bytesPath,
        context,
      );
      if (!copied.ok) return errorResult(copied.error.message);
      const record: ArtifactVersion = {
        version,
        title: args.title ?? latest?.title ?? fileName,
        fileName,
        mimeType,
        size: copied.value,
        storePath: paths.bytesPath,
        sourcePath: args.path,
        callId: api.callId,
        publishedAt: new Date(api.now()).toISOString(),
      };
      const meta = {
        ...record,
        artifact: artifactId,
        conversationId: api.conversationId,
      };
      const wrote = await store.writeFile(
        paths.metaPath,
        JSON.stringify(meta),
        context,
      );
      if (!wrote.ok) return errorResult(wrote.error.message);
      const committed = await api.commit(async (tx) => {
        const state = await tx.doc(ArtifactsDoc, api.conversationId);
        const entry = state.artifacts[artifactId] ?? { versions: [] };
        const held = entry.versions.find(
          (existing) => existing.version === version,
        );
        if (held !== undefined) return held.callId === api.callId;
        entry.versions.push(record);
        state.artifacts[artifactId] = entry;
        return true;
      }, context);
      if (committed !== true) {
        return errorResult(
          `Version ${version} of artifact ${artifactId} was already published by another call`,
        );
      }
      return publishedResult(artifactId, version);
    },
  });
}

function publishedResult(artifactId: string, version: number) {
  return {
    output: [
      {
        type: "text" as const,
        text: `Published version ${version} of artifact ${artifactId}. To publish a new version, call publish_artifact again with artifact: "${artifactId}".`,
      },
    ],
    structuredOutput: { artifact: artifactId, version },
    details: { artifact: artifactId, version },
  };
}

export function lastSegment(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path;
}

export function errorResult(text: string) {
  return {
    output: [{ type: "text" as const, text }],
    isError: true,
  };
}
