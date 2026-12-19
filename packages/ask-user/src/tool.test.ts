import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { ToolResultEntry } from "@earendil-works/pi-durable";
import { assert, describe, expect, it, onTestFinished } from "vitest";
import { open, RestartableMemoryStorage, submit } from "../tests/harness";
import {
  answers,
  pending,
  questionState,
  questions,
  respond,
} from "../tests/questions";
import { AskUserDoc } from "./state";

describe("ask_user tool", () => {
  it("installs the tool through the public extension", async () => {
    const opened = await open(undefined, { viaExtension: true });
    const submission = await submit(opened);
    const { questionId } = await pending(opened);
    await expect(
      respond(opened, questionId, answers(["SQLite"])),
    ).resolves.toBe("accepted");
    await submission.wait(context);
    const answered = await questionState(opened, questionId);
    assert(answered, "the answered question should exist");
    expect(answered).toMatchObject({
      status: "answered",
      answers: answers(["SQLite"]),
    });
  });

  it("publishes the winning answer", async () => {
    const opened = await open();
    const submission = await submit(opened);
    const { questionId } = await pending(opened);
    const watch = await opened.harness.watchDoc(
      AskUserDoc,
      opened.root.id,
      context,
    );
    assert(watch !== undefined, "the question document should be watchable");
    onTestFinished(async () => {
      await watch.stop();
    });
    const statuses: string[] = [];
    watch.start(async (call) => {
      if (call.kind !== "value") return;
      const status = call.value.questions[questionId]?.status;
      if (status !== undefined) statuses.push(status);
    });
    const winningAnswers = answers(["SQLite"]);
    await expect(respond(opened, questionId, winningAnswers)).resolves.toBe(
      "accepted",
    );
    await submission.wait(context);
    const [toolResult] = opened.results;
    assert(toolResult, "the tool should return a result");
    expect(toolResult.structuredOutput).toEqual({
      questions,
      answers: winningAnswers,
    });
    const answered = await questionState(opened, questionId);
    assert(answered, "the answered question should exist");
    expect(answered).toMatchObject({
      status: "answered",
      answers: winningAnswers,
      answeredBy: "test-client",
      settledAt: expect.any(String),
    });
    await expect(
      respond(opened, questionId, answers(["Postgres"])),
    ).resolves.toBe("duplicate");
    const afterDuplicate = await questionState(opened, questionId);
    expect(afterDuplicate).toEqual(answered);
    await expect.poll(() => statuses, { interval: 0 }).toContain("answered");
    const entries = await opened.root.entries({}, 100, undefined, context);
    const result = entries.items.find(
      (entry) => entry.kind === ToolResultEntry.kind,
    );
    assert(result, "the transcript should contain a tool result");
    const message = result.model?.[0];
    assert(message, "the tool result should contain a message");
    expect(message).toMatchObject({
      content: [{ type: "text", text: "Database: SQLite" }],
      details: { questions, answers: winningAnswers },
      isError: false,
    });
  });

  it("accepts multi-select and Other text", async () => {
    const multiple = questions.map((question) => ({
      ...question,
      multiSelect: true,
    }));
    const question = multiple[0];
    assert(question, "the multi-select fixture should contain a question");
    const opened = await open([
      fauxAssistantMessage(fauxToolCall("ask_user", { questions: multiple }), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("Done"),
    ]);
    const submission = await submit(opened);
    const { questionId } = await pending(opened);
    const value = [
      {
        question: question.question,
        header: question.header,
        selections: ["Postgres", "Other: A hosted database"],
      },
    ];
    await expect(respond(opened, questionId, value)).resolves.toBe("accepted");
    await submission.wait(context);
    const answered = await questionState(opened, questionId);
    assert(answered, "the answered question should exist");
    expect(answered.answers).toEqual(value);
  });

  it("accepts exactly one of two concurrent answers", async () => {
    const opened = await open();
    await submit(opened);
    const { questionId } = await pending(opened);
    const [first, second] = await Promise.all([
      respond(opened, questionId, answers(["SQLite"])),
      respond(opened, questionId, answers(["Postgres"])),
    ]);

    expect([first, second].sort()).toEqual(["accepted", "duplicate"]);
    await expect
      .poll(
        async () => {
          const current = await questionState(opened, questionId);
          return current?.status;
        },
        { interval: 0 },
      )
      .toBe("answered");
    const answered = await questionState(opened, questionId);
    assert(answered, "the answered question should exist");
    expect(answered.status).toBe("answered");
    expect([answers(["SQLite"]), answers(["Postgres"])]).toContainEqual(
      answered.answers,
    );
  });

  it("marks aborted questions cancelled", async () => {
    const opened = await open();
    await submit(opened);
    const { questionId } = await pending(opened);
    await opened.root.abort(context);
    await expect
      .poll(
        async () => {
          const current = await questionState(opened, questionId);
          return current?.status;
        },
        { interval: 0 },
      )
      .toBe("cancelled");
    const cancelled = await questionState(opened, questionId);
    assert(cancelled, "the cancelled question should exist");
    expect(cancelled).toMatchObject({
      status: "cancelled",
      settledAt: expect.any(String),
    });
    await expect(
      respond(opened, questionId, answers(["SQLite"])),
    ).resolves.toBe("duplicate");
  });

  describe("when the deadline passes", () => {
    it("expires after the resolved timeout", async () => {
      let now = 1_000;
      const seen: { conversationId: unknown; questions: unknown }[] = [];
      const opened = await open(undefined, {
        timeout: (input) => {
          seen.push({
            conversationId: input.conversationId,
            questions: input.questions,
          });
          return 50;
        },
        now: () => now,
      });
      const submission = await submit(opened);
      const { questionId } = await pending(opened);
      expect(seen).toEqual([{ conversationId: opened.root.id, questions }]);
      const beforeExpiry = await questionState(opened, questionId);
      assert(beforeExpiry, "the pending question should exist");
      expect(beforeExpiry.expiresAt).toBe(new Date(now + 50).toISOString());
      now += 51;
      await expect(
        respond(opened, questionId, answers(["SQLite"])),
      ).resolves.toBe("duplicate");
      opened.harness.resume();
      await submission.wait(context);
      const expired = await questionState(opened, questionId);
      assert(expired, "the expired question should exist");
      expect(expired).toMatchObject({
        status: "expired",
        settledAt: expect.any(String),
      });
      await expect(
        respond(opened, questionId, answers(["SQLite"])),
      ).resolves.toBe("duplicate");
      const [toolResult] = opened.results;
      assert(toolResult, "the tool should return an expired result");
      expect(toolResult.structuredOutput).toEqual({
        questions,
        answers: [],
        cancelled: true,
        expired: true,
      });
      const entries = await opened.root.entries({}, 100, undefined, context);
      const result = entries.items.find(
        (entry) => entry.kind === ToolResultEntry.kind,
      );
      assert(result, "the transcript should contain a tool result");
      const message = result.model?.[0];
      assert(message, "the tool result should contain a message");
      expect(message).toMatchObject({
        content: [{ type: "text", text: "User cancelled" }],
        details: { questions, answers: [], error: "cancelled" },
        isError: true,
      });
    });
  });

  describe("when interrupted before parking", () => {
    it("keeps an on-time answer when recovery happens after expiry", async () => {
      const storage = new RestartableMemoryStorage();
      let now = 1_000;
      const interrupted = Promise.withResolvers<void>();
      let opened = await open(undefined, {
        storage,
        timeout: () => 50,
        now: () => now,
        interruptBeforePark: () => {
          now += 25;
          interrupted.resolve();
        },
      });
      const submission = await submit(opened);
      await interrupted.promise;
      const { questionId, asked } = await pending(opened);
      await expect(
        respond(opened, questionId, answers(["SQLite"])),
      ).resolves.toBe("accepted");
      await opened.harness.close(context);
      now += 50;
      opened = await open([fauxAssistantMessage("Recovered")], {
        storage,
        now: () => now,
      });
      const recovered = await opened.harness.submission(submission.id, context);
      assert(recovered, "the submission should survive recovery");
      await recovered.wait(context);
      const answered = await questionState(opened, questionId);
      assert(answered, "the answered question should exist");
      expect(answered).toMatchObject({
        status: "answered",
        askedAt: asked.askedAt,
        expiresAt: asked.expiresAt,
        answers: answers(["SQLite"]),
      });
    });

    it("preserves the deadline without an early answer", async () => {
      const storage = new RestartableMemoryStorage();
      let now = 1_000;
      const interrupted = Promise.withResolvers<void>();
      let opened = await open(undefined, {
        storage,
        timeout: () => 50,
        now: () => now,
        interruptBeforePark: () => {
          now += 25;
          interrupted.resolve();
        },
      });
      const submission = await submit(opened);
      await interrupted.promise;
      const { questionId, asked } = await pending(opened);
      await opened.harness.close(context);
      opened = await open([fauxAssistantMessage("Recovered")], {
        storage,
        now: () => now,
      });
      const recovered = await opened.harness.submission(submission.id, context);
      assert(recovered, "the submission should survive recovery");
      const parked = await pending(opened);
      expect(parked.asked).toEqual(asked);
      await expect(
        respond(opened, questionId, answers(["SQLite"])),
      ).resolves.toBe("accepted");
      await recovered.wait(context);
      const answered = await questionState(opened, questionId);
      assert(answered, "the answered question should exist");
      expect(answered).toMatchObject({
        status: "answered",
        askedAt: asked.askedAt,
        expiresAt: asked.expiresAt,
      });
    });

    it("keeps the original deadline when the timeout is removed", async () => {
      const storage = new RestartableMemoryStorage();
      let now = 1_000;
      const interrupted = Promise.withResolvers<void>();
      let opened = await open(undefined, {
        storage,
        timeout: () => 50,
        now: () => now,
        interruptBeforePark: () => {
          now += 25;
          interrupted.resolve();
        },
      });
      const submission = await submit(opened);
      await interrupted.promise;
      const { questionId, asked } = await pending(opened);
      await opened.harness.close(context);
      opened = await open([fauxAssistantMessage("Recovered")], {
        storage,
        timeout: () => undefined,
        now: () => now,
      });
      const recovered = await opened.harness.submission(submission.id, context);
      assert(recovered, "the submission should survive recovery");
      const parked = await pending(opened);
      expect(parked.asked).toEqual(asked);
      now += 51;
      opened.harness.resume();
      await recovered.wait(context);
      const expired = await questionState(opened, questionId);
      assert(expired, "the expired question should exist");
      expect(expired).toMatchObject({
        status: "expired",
        askedAt: asked.askedAt,
        expiresAt: asked.expiresAt,
      });
    });

    it("keeps an untimed question untimed when a timeout is configured later", async () => {
      const storage = new RestartableMemoryStorage();
      let now = 1_000;
      const interrupted = Promise.withResolvers<void>();
      let opened = await open(undefined, {
        storage,
        now: () => now,
        interruptBeforePark: () => {
          interrupted.resolve();
        },
      });
      const submission = await submit(opened);
      await interrupted.promise;
      const { questionId, asked } = await pending(opened);
      expect(asked.expiresAt).toBeUndefined();
      await opened.harness.close(context);
      opened = await open([fauxAssistantMessage("Recovered")], {
        storage,
        timeout: () => 50,
        now: () => now,
      });
      const recovered = await opened.harness.submission(submission.id, context);
      assert(recovered, "the submission should survive recovery");
      const parked = await pending(opened);
      expect(parked.asked).toEqual(asked);
      now += 100;
      opened.harness.resume();
      await expect(
        respond(opened, questionId, answers(["SQLite"])),
      ).resolves.toBe("accepted");
      await recovered.wait(context);
      const answered = await questionState(opened, questionId);
      assert(answered, "the answered question should exist");
      expect(answered).toMatchObject({
        status: "answered",
        askedAt: asked.askedAt,
      });
      expect(answered.expiresAt).toBeUndefined();
    });
  });

  describe("when restarted while parked", () => {
    it("resumes and accepts an answer", async () => {
      const storage = new RestartableMemoryStorage();
      let opened = await open(undefined, { storage });
      const submission = await submit(opened);
      const { questionId } = await pending(opened);
      await opened.harness.close(context);
      opened = await open([fauxAssistantMessage("Recovered")], { storage });
      opened.harness.resume();
      await expect(
        respond(opened, questionId, answers(["Postgres"])),
      ).resolves.toBe("accepted");
      const recovered = await opened.harness.submission(submission.id, context);
      assert(recovered, "the submission should survive recovery");
      await recovered.wait(context);
      const answered = await questionState(opened, questionId);
      assert(answered, "the answered question should exist");
      expect(answered).toMatchObject({
        status: "answered",
        answers: answers(["Postgres"]),
      });
    });
  });
});
