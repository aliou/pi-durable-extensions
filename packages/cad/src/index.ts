import { defineExtension } from "@earendil-works/pi-durable";
import { createBuildTool } from "./build";
import type { CadCommand } from "./command";
import { createExamineTool, ReadRevisionFileTool } from "./examine";
import { CadJobTask, CadPrepareTask } from "./job";
import { CAD_EXTENSION_NAME } from "./names";
import { type CadReviewerOptions, createReviewTool } from "./review";
import { SubmitReviewTool } from "./submit-review";
import { createSubmitRevisionTool } from "./submit-revision";

export type { CadCommand } from "./command";
export { CAD_BRIEF_KIND, CAD_REPORT_KIND } from "./names";
export type { CadReviewerOptions } from "./review";
export type { CadJobDetails } from "./start-job";
export {
  type CadDesign,
  type CadDesignRevision,
  CadDesignsDoc,
  type CadDesignsState,
  type CadFile,
  type CadJob,
  type CadJobStage,
  type CadJobStatus,
  CadJobsDoc,
  type CadJobsState,
  type CadParameter,
  type CadPrintCheck,
  type CadPrintFinding,
  type CadReview,
  type CadReviewFinding,
  CadRevisionDoc,
  type CadRevisionState,
  type CadVerdict,
} from "./state";

export type CadOptions = {
  command?: CadCommand;
  reviewer?: CadReviewerOptions;
};

export function createCadExtension(options: CadOptions = {}) {
  const command = options.command ?? ["cad"];
  const submitRevision = createSubmitRevisionTool(command);
  const examine = createExamineTool(command);
  return defineExtension({
    name: CAD_EXTENSION_NAME,
    tasks: [CadJobTask, CadPrepareTask],
    tools: [
      createBuildTool(submitRevision),
      createReviewTool(options.reviewer ?? {}, [
        examine,
        ReadRevisionFileTool,
        SubmitReviewTool,
      ]),
      submitRevision,
      SubmitReviewTool,
      examine,
      ReadRevisionFileTool,
    ],
  });
}
