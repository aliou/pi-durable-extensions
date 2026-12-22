import {
  configure,
  defineTool,
  type ToolExecutionApi,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { entryBeforeCall, hasActiveJob } from "./conversation";
import { joinPath } from "./environment";
import {
  CAD_BUILD_TOOL_NAME,
  CAD_JOB_KEY_MEMO,
  CAD_REVIEW_TOOL_NAME,
} from "./names";
import { BUILD_DESCRIPTION, buildBrief } from "./prompt";
import {
  type CadJobDetails,
  errorResult,
  jobDirectory,
  startedResult,
  startJob,
} from "./start-job";
import { CadDesignsDoc, CadJobsDoc } from "./state";

const ORCHESTRATOR_TOOLS = [CAD_BUILD_TOOL_NAME, CAD_REVIEW_TOOL_NAME];

export function createBuildTool(submitRevision: ToolRegistration) {
  return defineTool({
    name: CAD_BUILD_TOOL_NAME,
    description: BUILD_DESCRIPTION,
    parameters: obj({
      design: str({
        pattern: "^[a-z0-9][a-z0-9-]{0,47}$",
        description: "Short kebab-case id of the design, such as key-fob-dock.",
      }),
      title: str({ minLength: 1, description: "Display name of the design." }),
      brief: str({ minLength: 1, description: "What to build or change." }),
    }),
    executionMode: "sequential",
    replay: "safe",
    execute: async (args, api: ToolExecutionApi<CadJobDetails>, context) => {
      const env = api.env;
      if (env === undefined) {
        return errorResult("cad_build needs an environment");
      }
      const key = await api.memo(
        CAD_JOB_KEY_MEMO,
        crypto.randomUUID(),
        context,
      );
      const directory = await jobDirectory(env, args.design, key, context);
      const sourceDirectory = await joinPath(env, [directory, "work"], context);
      const agent = await api.agent(context);
      const offered = agent.tools.filter(
        (tool) => !ORCHESTRATOR_TOOLS.includes(tool.name),
      );
      const enabled = new Map(
        [...offered, ...agent.callable, ...agent.deferred]
          .filter((tool) => !ORCHESTRATOR_TOOLS.includes(tool.name))
          .map((tool) => [tool.name, tool]),
      );
      enabled.set(submitRevision.name, submitRevision);
      const started = await api.commit(async (tx) => {
        const { jobs } = await tx.doc(CadJobsDoc, api.conversationId);
        const existing = jobs[key];
        if (existing !== undefined) return existing.conversationId;
        const active = await hasActiveJob(tx, api.conversationId, args.design);
        if (active) {
          return undefined;
        }
        const at = await entryBeforeCall(tx, api.conversationId, api.taskId);
        const { designs } = await tx.doc(CadDesignsDoc, api.conversationId);
        const latest = designs[args.design]?.revisions.at(-1);
        const baseSource =
          latest === undefined
            ? null
            : await joinPath(env, [latest.directory, "source"], context);
        const input = {
          key,
          directory,
          sourceDirectory,
          baseSource,
          message: buildBrief({
            title: args.title,
            brief: args.brief,
            directory: sourceDirectory,
            revising: baseSource !== null,
          }),
        };
        return startJob(
          tx,
          api,
          input,
          { ...args, kind: "build", revisionKey: null },
          async (ownership) => {
            const child =
              at === undefined
                ? await tx.createConversation(ownership)
                : await tx.forkConversation(api.conversationId, at, ownership);
            await configure(tx, child.id, {
              tools: [...enabled.values()],
              modelTools: [...offered, submitRevision],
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
        `Started building ${args.design}. The result will arrive as a message.`,
      );
    },
  });
}
