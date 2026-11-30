import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  contentText,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { assert, describe, expect, it } from "vitest";
import { launch, state, summarizationConversations } from "../tests/activity";
import { harnessSuite, idle } from "../tests/harness";

const harness = harnessSuite();

describe("set_summary", () => {
  it("stores only the first summary in a tool round", async () => {
    const opened = await harness.open([
      fauxAssistantMessage(
        [
          fauxToolCall(
            "set_summary",
            { summary: "First summary" },
            { id: "first" },
          ),
          fauxToolCall(
            "set_summary",
            { summary: "Second summary" },
            { id: "second" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    ]);

    await launch(opened);
    await idle(opened);
    const current = await state(opened);
    const [child] = await summarizationConversations(opened);
    assert(child, "summarization conversation should exist");
    const conversation = await opened.harness.conversation(child.id, context);
    assert(conversation, "summarization handle should exist");
    const page = await conversation.entries(
      { order: "descending" },
      20,
      undefined,
      context,
    );
    const toolResults = page.items.flatMap((entry) =>
      (entry.model ?? []).filter((message) => message.role === "toolResult"),
    );

    expect(current?.latest).toMatchObject({
      summary: "First summary",
      runOutcome: "done",
    });
    expect(toolResults).toHaveLength(2);
    const [firstResult] = toolResults;
    assert(firstResult?.role === "toolResult");
    expect(firstResult.toolName).toBe("set_summary");
    expect(contentText(firstResult.content)).toBe("Summary stored");
    expect(opened.faux.state.callCount).toBe(1);
  });
});
