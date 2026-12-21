import { defineTool } from "@earendil-works/pi-durable";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import { copyFile } from "./copy";
import { FETCH_ARTIFACT_TOOL_NAME } from "./names";
import { errorResult } from "./publish";
import { ArtifactsDoc } from "./state";
import { type ArtifactsOptions, resolveStore } from "./store";

const DESCRIPTION = `Copy a published artifact version to a path in your environment. Use it when the file you published is no longer in your environment and you need to revise it. The copy is a working file: editing it does not update the artifact. To publish your changes, call publish_artifact with the same artifact id.`;

const FetchParameters = obj({
  artifact: str({ description: "Artifact id." }),
  version: opt(
    num({
      description:
        "Version to fetch. Omitted: the latest version in this conversation's manifest.",
    }),
  ),
  path: str({ description: "Destination in the agent's environment." }),
});

export function createFetchArtifactTool(options: ArtifactsOptions) {
  return defineTool({
    name: FETCH_ARTIFACT_TOOL_NAME,
    description: DESCRIPTION,
    parameters: FetchParameters,
    replay: "safe",
    execute: async (args, api, context) => {
      const env = api.env;
      if (env === undefined) {
        return errorResult("fetch_artifact needs an environment");
      }
      const manifest = await api.snapshot(
        ArtifactsDoc,
        api.conversationId,
        context,
      );
      const stored = manifest?.artifacts[args.artifact];
      if (stored === undefined) {
        return errorResult(`Unknown artifact ${args.artifact}`);
      }
      const record =
        args.version === undefined
          ? stored.versions.at(-1)
          : stored.versions.find(
              (existing) => existing.version === args.version,
            );
      if (record === undefined) {
        return errorResult(
          `Artifact ${args.artifact} has no version ${args.version}`,
        );
      }
      const store = await resolveStore(options, api, context);
      const copied = await copyFile(
        store,
        record.storePath,
        env,
        args.path,
        context,
      );
      if (!copied.ok) return errorResult(copied.error.message);
      return {
        output: [
          {
            type: "text",
            text: `Fetched version ${record.version} of artifact ${args.artifact} to ${args.path}. The copy is a working file: editing it does not update the artifact. To publish your changes, call publish_artifact with artifact: "${args.artifact}".`,
          },
        ],
      };
    },
  });
}
