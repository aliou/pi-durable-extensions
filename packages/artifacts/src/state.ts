import { defineDoc } from "@earendil-works/pi-durable";
import { ARTIFACTS_MANIFEST_KIND } from "./names";

export type ArtifactVersion = {
  version: number;
  title: string;
  fileName: string;
  mimeType: string;
  size: number;
  storePath: string;
  sourcePath: string;
  callId: string;
  publishedAt: string;
};

export type ArtifactsState = {
  artifacts: Record<string, { versions: ArtifactVersion[] }>;
};

export const ArtifactsDoc = defineDoc<ArtifactsState>({
  kind: ARTIFACTS_MANIFEST_KIND,
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({ artifacts: {} }),
  checkpointWhen: () => false,
});
