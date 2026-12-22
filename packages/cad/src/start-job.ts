import type { Context } from "@earendil-works/chord/context";
import type {
  ConversationId,
  ToolExecutionApi,
  Tx,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { expectOk, joinPath } from "./environment";
import { type CadJobInput, CadJobTask } from "./job";
import { type CadJob, CadJobsDoc } from "./state";

export type CadJobDetails = {
  job: string;
  design: string;
  conversationId: ConversationId;
};

export async function jobDirectory(
  env: ExecutionEnv,
  design: string,
  key: string,
  context: Context,
): Promise<string> {
  const relative = await joinPath(env, [".cad", design, key], context);
  return await expectOk(env.absolutePath(relative, context));
}

export async function startJob(
  tx: Tx,
  api: ToolExecutionApi<CadJobDetails>,
  input: CadJobInput,
  job: Pick<CadJob, "kind" | "design" | "title" | "brief" | "revisionKey">,
  createChild: (ownership: {
    ownership: { kind: "task"; taskId: Awaited<ReturnType<Tx["createTask"]>> };
  }) => Promise<ConversationId>,
): Promise<ConversationId> {
  const taskId = await tx.createTask(CadJobTask, input, {
    ownership: { kind: "conversation" },
    conversationId: api.conversationId,
    background: true,
  });
  const conversationId = await createChild({
    ownership: { kind: "task", taskId },
  });
  const { jobs } = await tx.doc(CadJobsDoc, api.conversationId);
  jobs[input.key] = {
    ...job,
    taskId,
    conversationId,
    directory: input.directory,
    status: "running",
    stage: "working",
    message: null,
    startedAt: new Date(api.now()).toISOString(),
    endedAt: null,
  };
  return conversationId;
}

export function startedResult(details: CadJobDetails, text: string) {
  return { output: [{ type: "text" as const, text }], details };
}

export function errorResult(text: string) {
  return { output: [{ type: "text" as const, text }], isError: true };
}
