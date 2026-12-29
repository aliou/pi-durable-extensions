import {
  configure,
  defineTool,
  type Extension,
  type ModelRef,
  type ToolExecutionApi,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { hasActiveJob, userMessages } from "./conversation";
import { joinPath } from "./environment";
import {
  CAD_EXTENSION_NAME,
  CAD_JOB_KEY_MEMO,
  CAD_REVIEW_TOOL_NAME,
} from "./names";
import {
  REVIEW_DESCRIPTION,
  REVIEWER_INSTRUCTIONS,
  reviewBrief,
} from "./prompt";
import {
  type CadJobDetails,
  errorResult,
  jobDirectory,
  startedResult,
  startJob,
} from "./start-job";
import { CadDesignsDoc, CadJobsDoc, CadRevisionDoc } from "./state";

export type CadReviewerOptions = {
  model?: ModelRef;
  extensions?: readonly Extension[];
  tools?: readonly ToolRegistration[];
};

export function createReviewTool(
  reviewer: CadReviewerOptions,
  reviewerTools: readonly ToolRegistration[],
) {
  const tools = [...reviewerTools, ...(reviewer.tools ?? [])];
  return defineTool({
    name: CAD_REVIEW_TOOL_NAME,
    description: REVIEW_DESCRIPTION,
    parameters: obj({
      design: str({ description: "Id of the design to review." }),
    }),
    executionMode: "sequential",
    replay: "safe",
    execute: async (args, api: ToolExecutionApi<CadJobDetails>, context) => {
      const env = api.env;
      if (env === undefined) {
        return errorResult("cad_review needs an environment");
      }
      const key = await api.memo(
        CAD_JOB_KEY_MEMO,
        crypto.randomUUID(),
        context,
      );
      const state = await api.snapshot(
        CadDesignsDoc,
        api.conversationId,
        context,
      );
      const latest = state?.designs[args.design]?.revisions.at(-1);
      if (latest === undefined) {
        return errorResult(`Design ${args.design} has no revision to review`);
      }
      const revision = await api.snapshot(
        CadRevisionDoc,
        api.conversationId,
        latest.key,
        context,
      );
      if (revision === undefined) {
        return errorResult(`Revision ${latest.number} is not available`);
      }
      const directory = await jobDirectory(env, args.design, key, context);
      const sourceDirectory = await joinPath(
        env,
        [directory, "review"],
        context,
      );
      const started = await api.commit(async (tx) => {
        const { jobs } = await tx.doc(CadJobsDoc, api.conversationId);
        const existing = jobs[key];
        if (existing !== undefined) return existing.conversationId;
        const active = await hasActiveJob(tx, api.conversationId, args.design);
        if (active) {
          return undefined;
        }
        const message = reviewBrief({
          revision,
          userMessages: await userMessages(tx, api.conversationId),
        });
        return startJob(
          tx,
          api,
          { key, message, directory, sourceDirectory, baseSource: null },
          {
            kind: "review",
            design: args.design,
            title: revision.title,
            brief: "",
            revisionKey: latest.key,
          },
          async (ownership) => {
            const child = await tx.createConversation(ownership);
            await configure(tx, child.id, {
              model: reviewer.model,
              extensions: [
                { name: CAD_EXTENSION_NAME },
                ...(reviewer.extensions ?? []),
              ],
              tools,
              modelTools: tools,
              instructions: REVIEWER_INSTRUCTIONS,
            });
            return child.id;
          },
        );
      }, context);
      if (started === undefined) {
        return errorResult(
          `Design ${args.design} already has a job running. Its result will arrive as a message.`,
        );
      }
      return startedResult(
        { job: key, design: args.design, conversationId: started },
        `Started reviewing revision ${latest.number} of ${args.design}. The findings will arrive as a message.`,
      );
    },
  });
}
