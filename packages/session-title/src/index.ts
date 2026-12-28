import type { Context } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  type ConversationId,
  type Cursor,
  defineExtension,
  type EntryId,
  GenerationTask,
  type HookApi,
  hook,
  hookTask,
  type ModelRef,
  type Tx,
} from "@earendil-works/pi-durable";
import {
  SESSION_TITLE_EXTENSION_NAME,
  SESSION_TITLE_REQUEST_KIND,
} from "./names";
import { buildTitlePrompt } from "./prompt";
import { createSessionTitleTasks } from "./tasks";
import { SetTitleTool } from "./tool";

export { SessionTitleDoc, type SessionTitleState } from "./state";

async function hasPriorAnswer(api: HookApi, first: EntryId, context: Context) {
  const before = Math.max(0, Number(first) - 1) as EntryId;
  let cursor: Cursor | undefined;
  do {
    const page = await api.entries(
      { maxEntryId: before, order: "descending" },
      100,
      cursor,
      context,
    );
    if (
      page.items.some(
        (entry) =>
          entry.kind === AssistantEntry.kind &&
          entry.model?.some(
            (message) =>
              message.role === "assistant" && message.stopReason === "stop",
          ),
      )
    )
      return true;
    cursor = page.next;
  } while (cursor !== undefined);
  return false;
}

export type SessionTitleOptions = { model?: ModelRef; instructions?: string };

export type SessionTitleOptionsResolver = (
  input: { conversationId: ConversationId; tx: Tx },
  context: Context,
) => SessionTitleOptions | Promise<SessionTitleOptions>;

export function createSessionTitleExtension(
  resolveOptions: SessionTitleOptionsResolver = () => ({}),
) {
  const { LaunchTitleTask, GenerateTitleTask } =
    createSessionTitleTasks(resolveOptions);
  return defineExtension({
    name: SESSION_TITLE_EXTENSION_NAME,
    tools: [SetTitleTool],
    tasks: [LaunchTitleTask, GenerateTitleTask],
    hooks: [
      hook(GenerationTask, {
        afterRun: async (run, api, context) => {
          if (run.reason !== "answer") return;
          const first = await api.entry(run.first, context);
          if (first?.kind === SESSION_TITLE_REQUEST_KIND) return;
          if (await hasPriorAnswer(api, run.first, context)) return;
          const range = { minEntryId: run.first, maxEntryId: run.last };
          const opening = await api.entries(
            { ...range, order: "ascending" },
            100,
            undefined,
            context,
          );
          const recent = await api.entries(
            { ...range, order: "descending" },
            100,
            undefined,
            context,
          );
          return {
            tasks: [
              hookTask(LaunchTitleTask, {
                prompt: buildTitlePrompt(opening.items, recent.items),
              }),
            ],
          };
        },
      }),
    ],
  });
}
