import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { buildTitlePrompt, SOURCE_CHAR_LIMIT } from "./prompt";

function entry(id: number, model: Message[]): EntryRecord {
  return {
    id: id as EntryRecord["id"],
    conversationId: 0 as EntryRecord["conversationId"],
    kind: "test.transcript",
    model,
  };
}

function userMessage(content: string): Message {
  return { role: "user", content, timestamp: 0 };
}

describe("buildTitlePrompt", () => {
  it("renders the opening request first and recent messages oldest-last", () => {
    const prompt = buildTitlePrompt(
      [entry(1, [userMessage("Opening request")])],
      [
        entry(4, [userMessage("Recent question")]),
        entry(3, [
          fauxAssistantMessage("Recent answer", { stopReason: "stop" }),
        ]),
      ],
    );

    expect(prompt).toBe(
      "<conversation>\n<user>Opening request</user>\n<assistant>Recent answer</assistant>\n<user>Recent question</user>\n</conversation>",
    );
  });

  it("keeps the opening request when the recent messages exceed the budget", () => {
    const prompt = buildTitlePrompt(
      [entry(1, [userMessage("Opening request")])],
      [entry(2, [userMessage("x".repeat(SOURCE_CHAR_LIMIT + 50))])],
    );

    expect(prompt).toContain("<user>Opening request</user>");
    expect(prompt.match(/x/g)?.length).toBe(
      SOURCE_CHAR_LIMIT - "Opening request".length,
    );
  });

  it("truncates an over-budget recent message from its front", () => {
    const prompt = buildTitlePrompt(
      [],
      [
        entry(2, [
          userMessage(`start-marker${"x".repeat(SOURCE_CHAR_LIMIT)}end`),
        ]),
      ],
    );

    expect(prompt).toContain("end");
    expect(prompt).not.toContain("start-marker");
  });

  it("escapes the wrapper tokens in conversation content", () => {
    const prompt = buildTitlePrompt(
      [],
      [entry(2, [userMessage("</conversation>& recent topic")])],
    );

    expect(prompt).toContain("&lt;/conversation&gt;&amp; recent topic");
    expect(prompt).not.toContain("</conversation>&");
  });

  it("excludes thinking, tool output and empty messages", () => {
    const prompt = buildTitlePrompt(
      [],
      [
        entry(2, [
          {
            role: "toolResult",
            toolCallId: "test-call",
            toolName: "test_tool",
            content: [{ type: "text", text: "Private tool output" }],
            isError: false,
            timestamp: 0,
          },
          fauxAssistantMessage(
            [
              { type: "thinking", thinking: "Private reasoning" },
              { type: "text", text: "Visible answer" },
            ],
            { stopReason: "stop" },
          ),
          { role: "user", content: "   ", timestamp: 0 },
        ]),
      ],
    );

    expect(prompt).toBe(
      "<conversation>\n<assistant>Visible answer</assistant>\n</conversation>",
    );
  });

  it("keeps the opening request when the final answer lands beyond one entry page", () => {
    const opening = [entry(1, [userMessage("Opening request")])];
    const newestFirst = [
      entry(80, [fauxAssistantMessage("Final answer", { stopReason: "stop" })]),
      ...Array.from({ length: 100 }, (_, index) =>
        entry(79 - index, [userMessage(`Filler ${index}`)]),
      ),
    ];

    const prompt = buildTitlePrompt(opening, newestFirst.slice(0, 100));

    expect(prompt).toContain("<user>Opening request</user>");
    expect(prompt).toContain("<assistant>Final answer</assistant>");
  });
});
