import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { assert, describe, expect, it } from "vitest";
import { open, submit } from "../tests/harness";
import { answers, pending, questionState, respond } from "../tests/questions";
import { answer, askUserResponder } from "./answer";

describe("ask_user answers", () => {
  describe("when answers are invalid", () => {
    it.each([
      ["an unknown label", answers(["Unknown"])],
      ["the wrong question count", []],
    ])("rejects %s", async (_name, value) => {
      const opened = await open();
      await submit(opened);
      const { questionId } = await pending(opened);
      await expect(respond(opened, questionId, value)).resolves.toBe("invalid");
      const asked = await questionState(opened, questionId);
      assert(asked, "the pending question should remain stored");
      expect(asked.status).toBe("pending");
    });

    it("rejects multiple selections for a single-select question", async () => {
      const opened = await open();
      await submit(opened);
      const { questionId } = await pending(opened);
      await expect(
        respond(opened, questionId, answers(["SQLite", "Postgres"])),
      ).resolves.toBe("invalid");
      const asked = await questionState(opened, questionId);
      assert(asked, "the pending question should remain stored");
      expect(asked.status).toBe("pending");
    });
  });

  it("rejects an unknown question", async () => {
    const opened = await open();
    await submit(opened);
    await pending(opened);
    await expect(
      answer(
        opened.harness,
        opened.root.id,
        {
          questionId: "missing",
          answers: answers(["SQLite"]),
          author: "test-client",
        },
        context,
      ),
    ).resolves.toBe("not_found");
  });

  describe("when responding through channels", () => {
    it("rejects a ref for another extension", async () => {
      const opened = await open();
      await submit(opened);
      const { questionId } = await pending(opened);
      await expect(
        askUserResponder(
          opened.harness,
          opened.root.id,
          {
            author: "chat-user",
            requestId: "response-1",
            ref: "other:1",
            value: answers(["SQLite"]),
          },
          context,
        ),
      ).resolves.toBe("invalid");
      const asked = await questionState(opened, questionId);
      assert(asked, "the question should remain stored");
      expect(asked.status).toBe("pending");
    });

    it("rejects a non-array answer value", async () => {
      const opened = await open();
      await submit(opened);
      const { questionId } = await pending(opened);
      await expect(
        askUserResponder(
          opened.harness,
          opened.root.id,
          {
            author: "chat-user",
            requestId: "response-1",
            ref: `ask-user:${questionId}`,
            value: "SQLite",
          },
          context,
        ),
      ).resolves.toBe("invalid");
      const asked = await questionState(opened, questionId);
      assert(asked, "the question should remain stored");
      expect(asked.status).toBe("pending");
    });

    it("persists the channel author on the winning answer", async () => {
      const opened = await open();
      const submission = await submit(opened);
      const { questionId } = await pending(opened);
      await expect(
        askUserResponder(
          opened.harness,
          opened.root.id,
          {
            author: "chat-user",
            requestId: "response-1",
            ref: `ask-user:${questionId}`,
            value: answers(["SQLite"]),
          },
          context,
        ),
      ).resolves.toBe("accepted");
      await submission.wait(context);
      const answered = await questionState(opened, questionId);
      assert(answered, "the answered question should exist");
      expect(answered).toMatchObject({
        status: "answered",
        answeredBy: "chat-user",
      });
    });
  });
});
