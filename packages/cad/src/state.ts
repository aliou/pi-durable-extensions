import {
  type ConversationId,
  defineDoc,
  defineDocFamily,
} from "@earendil-works/pi-durable";
import {
  arr,
  num,
  obj,
  oneOf,
  type Static,
  str,
} from "@earendil-works/pi-schema";
import { CAD_DESIGNS_KIND, CAD_JOBS_KIND, CAD_REVISION_KIND } from "./names";

export type CadFile = {
  path: string;
  mimeType: string;
  size: number;
};

export type CadVerdict = "blocking" | "clear";

export type CadDesignRevision = {
  key: string;
  number: number;
  createdAt: string;
  directory: string;
  snapshot: CadFile;
  verdict: CadVerdict | null;
};

export type CadDesign = {
  title: string;
  revisions: CadDesignRevision[];
};

export type CadDesignsState = {
  designs: Record<string, CadDesign>;
};

export type CadJobStatus = "running" | "completed" | "failed" | "stopped";

export type CadJobStage = "working" | "building" | "checking" | "exporting";

export type CadJob = {
  kind: "build" | "review";
  design: string;
  title: string;
  brief: string;
  taskId: number;
  conversationId: ConversationId;
  directory: string;
  revisionKey: string | null;
  status: CadJobStatus;
  stage: CadJobStage;
  message: string | null;
  startedAt: string;
  endedAt: string | null;
};

export type CadJobsState = {
  jobs: Record<string, CadJob>;
};

const Vector = arr(num(), { minItems: 3, maxItems: 3 });

export const CadBounds = obj(
  { min: Vector, max: Vector, size: Vector },
  { open: true },
);

export type CadParameter = {
  name: string;
  value: string | number | boolean;
  unit: string | null;
  min: number | null;
  max: number | null;
  source: string;
};

export type CadPrintFinding = {
  severity: string;
  code: string;
  message: string;
  location: string | null;
  hint: string | null;
};

export type CadPrintCheck = {
  status: "passed" | "failed" | "not_checked";
  summary: string;
  findings: CadPrintFinding[];
  acceptedBecause: string | null;
};

export const CadReviewFinding = obj({
  severity: oneOf(["critical", "high", "medium", "low"]),
  hazard: str({
    minLength: 1,
    description: "Who is hurt or what fails, and how it happens.",
  }),
  evidence: str({
    minLength: 1,
    description:
      "Measurement, calculation, solver result, image, or source that shows it.",
  }),
  recommendation: str({ minLength: 1, description: "The change to make." }),
});
export type CadReviewFinding = Static<typeof CadReviewFinding>;

export type CadReview = {
  key: string;
  conversationId: ConversationId;
  verdict: CadVerdict;
  findings: CadReviewFinding[];
  notChecked: string[];
  createdAt: string;
};

export type CadRevisionState = {
  design: string;
  title: string;
  number: number;
  createdAt: string;
  conversationId: ConversationId;
  environment: string;
  directory: string;
  source: { directory: string; script: string; model: string; digest: string };
  files: {
    glb: CadFile;
    step: CadFile;
    stl: CadFile;
    threeMf: CadFile;
    snapshot: CadFile;
  };
  measurements: {
    boundsMm: { min: number[]; max: number[]; size: number[] };
    volumeMm3: number;
    parts: number;
  };
  parameters: CadParameter[];
  print: { technology: string; material: string; buildVolume: string | null };
  printCheck: CadPrintCheck;
  brief: string;
  summary: string;
  assumptions: string[];
  assembly: string[];
  reviews: CadReview[];
};

export const CadDesignsDoc = defineDoc<CadDesignsState>({
  kind: CAD_DESIGNS_KIND,
  version: 1,
  scope: "conversation",
  history: "rewindable",
  fork: "asOf",
  initial: () => ({ designs: {} }),
  checkpointWhen: () => false,
});

export const CadJobsDoc = defineDoc<CadJobsState>({
  kind: CAD_JOBS_KIND,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ jobs: {} }),
  checkpointWhen: () => false,
});

export const CadRevisionDoc = defineDocFamily<
  CadRevisionState,
  CadRevisionState
>({
  kind: CAD_REVISION_KIND,
  version: 1,
  scope: "conversation",
  family: true,
  history: "rewindable",
  fork: "asOf",
  initial: (seed) => seed,
  checkpointWhen: () => false,
});
