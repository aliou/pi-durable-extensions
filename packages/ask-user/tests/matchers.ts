import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { expect } from "vitest";
import { AskUserDoc } from "../src/state";
import type { AskUserState } from "../src/types";
import type { Opened } from "./harness";

declare module "vitest" {
  interface Matchers<R extends void | Promise<void> = void | Promise<void>> {
    toHavePendingQuestion(): R;
  }
}

expect.extend({
  async toHavePendingQuestion(received: Opened) {
    let current: AskUserState | undefined;
    let matches = false;
    await expect
      .poll(
        async () => {
          current = await received.harness.snapshot(
            AskUserDoc,
            received.root.id,
            context,
          );
          matches = Object.values(current?.questions ?? {}).some(
            (question) => question.status === "pending",
          );
          return matches;
        },
        { interval: 0 },
      )
      .toBe(true);
    return {
      pass: matches,
      message: () =>
        `expected no pending question, received ${JSON.stringify(current)}`,
    };
  },
});
