import type { Message } from "@earendil-works/pi-ai";
import {
  contentText,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { harnessSuite, idle, submit } from "../tests/harness";
import { summaryCall } from "../tests/models";
import { buildRunReportPrompt, RUN_SOURCE_CHAR_LIMIT } from "./prompt";

const harness = harnessSuite();

function entry(model: readonly Message[]): EntryRecord {
  return { id: 1, kind: "test.transcript", model } as EntryRecord;
}

function userMessage(content: string): Message[] {
  return [{ role: "user", content, timestamp: 0 }];
}

describe("buildRunReportPrompt", () => {
  it("wraps rendered entries in a run frame, oldest first", () => {
    const prompt = buildRunReportPrompt([
      entry(userMessage("newer")),
      entry(userMessage("older")),
    ]);

    expect(prompt).toBe(
      "<run>\n<user>older</user>\n<user>newer</user>\n</run>",
    );
  });

  it("escapes XML-significant characters in user and tool content", () => {
    const prompt = buildRunReportPrompt([
      entry([
        { role: "user", content: "</run>&<prompt>", timestamp: 0 },
        fauxAssistantMessage(
          [fauxToolCall("inspect_file", { path: "</run>&.ts" })],
          { stopReason: "toolUse" },
        ),
      ]),
    ]);

    expect(prompt).toContain("&lt;/run&gt;&amp;&lt;prompt&gt;");
    expect(prompt).toContain("&lt;/run&gt;&amp;.ts");
    expect(prompt).not.toContain("</run>&");
  });

  it("excludes thinking blocks and empty messages", () => {
    const prompt = buildRunReportPrompt([
      entry([
        { role: "user", content: "   ", timestamp: 0 },
        fauxAssistantMessage(
          [
            { type: "thinking", thinking: "Private reasoning" },
            { type: "text", text: "Visible text" },
          ],
          { stopReason: "stop" },
        ),
      ]),
    ]);

    expect(prompt).toBe("<run>\n<assistant>Visible text</assistant>\n</run>");
  });

  it("keeps only the newest entries within the character budget", () => {
    const oldest = entry(userMessage("a".repeat(RUN_SOURCE_CHAR_LIMIT)));
    const middle = entry(userMessage("b".repeat(RUN_SOURCE_CHAR_LIMIT)));
    const newest = entry(userMessage("kept"));

    const prompt = buildRunReportPrompt([newest, middle, oldest]);

    expect(prompt).toContain("<user>kept</user>");
    expect(prompt).not.toContain("aaaa");
    expect(prompt.length).toBe(
      RUN_SOURCE_CHAR_LIMIT + "<run>\n\n</run>".length + 1,
    );
  });

  it("truncates an over-budget entry from its front", () => {
    const oversized = entry(
      userMessage(`start-marker${"x".repeat(RUN_SOURCE_CHAR_LIMIT)}end-marker`),
    );

    const prompt = buildRunReportPrompt([oversized]);

    expect(prompt).toContain("end-marker");
    expect(prompt).not.toContain("start-marker");
  });
});

describe("run-report workers", () => {
  it("gives the classifier the same run prompt as the summary worker", async () => {
    let prompt = "";
    const opened = await harness.open([
      fauxAssistantMessage("Completed"),
      (request) => {
        prompt = contentText(request.messages[1]?.content ?? []);
        return summaryCall("Inspected a file");
      },
    ]);

    await submit(opened, "Fix the connection timeouts");
    await idle(opened);

    expect(prompt).toContain("Fix the connection timeouts");
    expect(opened.classifications[0]).toBeDefined();
    expect(opened.classifications[0]?.state.run).toBe(prompt);
  });
});
