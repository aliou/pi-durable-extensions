import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { EntryId } from "@earendil-works/pi-durable";
import { assert } from "vitest";
import { ActivitySummaryDoc } from "../src/index";
import { createActivitySummaryTasks } from "../src/tasks";
import type { Opened } from "./harness";
import { classifierModel, summaryModel } from "./models";

export const { LaunchSummaryTask } = createActivitySummaryTasks(
  summaryModel,
  classifierModel,
  null,
);

export async function state(opened: Opened) {
  return opened.harness.snapshot(ActivitySummaryDoc, opened.root.id, context);
}

export async function writeEntry(opened: Opened, content = "Recent request") {
  await opened.root.submit(
    {
      type: "write",
      entry: {
        kind: "test.transcript",
        model: [{ role: "user", content, timestamp: 0 }],
      },
    },
    context,
  );
  const entries = await opened.root.entries(
    { order: "descending" },
    1,
    undefined,
    context,
  );
  const entry = entries.items[0];
  assert(entry, "source entry should exist");
  return entry.id;
}

export async function startLaunch(
  opened: Opened,
  prompt: string,
  runEntryId: EntryId,
) {
  await opened.root.commit(
    async (tx) =>
      tx.createTask(
        LaunchSummaryTask,
        { prompt, runEntryId },
        {
          ownership: { kind: "conversation" },
          conversationId: opened.root.id,
        },
      ),
    context,
  );
  opened.harness.resume();
}

export async function launch(
  opened: Opened,
  prompt = "<run><user>Recent request</user></run>",
) {
  const runEntryId = await writeEntry(opened);
  await startLaunch(opened, prompt, runEntryId);
  return runEntryId;
}

export async function tasks(opened: Opened, kind?: string) {
  return opened.root.commit(async (tx) => {
    const page = await tx.scanTasks(
      { conversationId: opened.root.id, kind },
      100,
    );
    return page.items;
  }, context);
}

export async function summarizationConversations(opened: Opened) {
  return opened.root.commit(async (tx) => {
    const page = await tx.scanConversations(
      { ownerConversationId: opened.root.id },
      100,
    );
    return page.items;
  }, context);
}
