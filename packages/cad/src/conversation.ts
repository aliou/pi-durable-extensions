import type { Context } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import type {
  ConversationId,
  EntryId,
  TaskId,
  ToolExecutionApi,
  ToolTaskInput,
  Tx,
} from "@earendil-works/pi-durable";
import { CAD_JOB_TASK_NAME, CAD_REPORT_KIND } from "./names";
import { CadJobsDoc } from "./state";

const ENTRY_PAGE_SIZE = 100;

export async function entryBeforeCall(
  tx: Tx,
  conversationId: ConversationId,
  callTaskId: TaskId,
): Promise<EntryId | undefined> {
  const call = await tx.task(callTaskId);
  const input = call?.input as ToolTaskInput | undefined;
  if (input === undefined) return undefined;
  if (input.kind === "nested") {
    return entryBeforeCall(tx, conversationId, input.parent);
  }
  const page = await tx.scanEntries({ conversationId }, ENTRY_PAGE_SIZE);
  return page.items.find((entry) => entry.id < input.assistant)?.id;
}

export async function userMessages(
  tx: Tx,
  conversationId: ConversationId,
): Promise<string[]> {
  const messages: string[] = [];
  let page = await tx.scanEntries(
    { conversationId, order: "ascending" },
    ENTRY_PAGE_SIZE,
  );
  while (true) {
    for (const entry of page.items) {
      const message = entry.model?.[0];
      if (message?.role !== "user" || entry.kind === CAD_REPORT_KIND) continue;
      messages.push(
        typeof message.content === "string"
          ? message.content
          : contentText(message.content),
      );
    }
    if (page.next === undefined) return messages;
    page = await tx.scanEntries(
      { conversationId, order: "ascending" },
      ENTRY_PAGE_SIZE,
      page.next,
    );
  }
}

export async function currentJob(api: ToolExecutionApi, context: Context) {
  const owner = await api.commit(async (tx) => {
    const conversation = await tx.conversation(api.conversationId);
    if (conversation?.owner === undefined) return undefined;
    const task = await tx.task(conversation.owner.taskId);
    return task?.kind === CAD_JOB_TASK_NAME ? conversation.owner : undefined;
  }, context);
  if (owner === undefined) throw new Error("This tool works only in a CAD job");
  const parent = owner.conversationId;
  const state = await api.snapshot(CadJobsDoc, parent, context);
  const found = Object.entries(state?.jobs ?? {}).find(
    ([, job]) => job.taskId === owner.taskId,
  );
  if (found === undefined) throw new Error("The CAD job is gone");
  const [key, job] = found;
  return { key, job, parent };
}

export async function hasActiveJob(
  tx: Tx,
  conversationId: ConversationId,
  design: string,
): Promise<boolean> {
  const { jobs } = await tx.doc(CadJobsDoc, conversationId);
  for (const job of Object.values(jobs)) {
    if (job.design !== design || job.status !== "running") continue;
    const task = await tx.task(job.taskId as TaskId);
    if (task !== undefined && task.state.status !== "terminal") {
      return true;
    }
  }
  return false;
}
