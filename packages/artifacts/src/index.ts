import { defineExtension } from "@earendil-works/pi-durable";
import { createFetchArtifactTool } from "./fetch";
import { ARTIFACTS_EXTENSION_NAME } from "./names";
import { createPublishArtifactTool } from "./publish";
import type { ArtifactsOptions } from "./store";

export { PrefixedFileSystem } from "./prefixed-file-system";
export {
  ArtifactsDoc,
  type ArtifactsState,
  type ArtifactVersion,
} from "./state";
export type { ArtifactsOptions } from "./store";

export function createArtifactsExtension(options: ArtifactsOptions = {}) {
  return defineExtension({
    name: ARTIFACTS_EXTENSION_NAME,
    tools: [
      createPublishArtifactTool(options),
      createFetchArtifactTool(options),
    ],
  });
}

export const Artifacts = createArtifactsExtension();
