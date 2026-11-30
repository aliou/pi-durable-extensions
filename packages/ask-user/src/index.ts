import { defineExtension } from "@earendil-works/pi-durable";
import { createAskUserTool } from "./tool";
import type { AskUserTimeout } from "./types";

export { answer, askUserResponder } from "./answer";
export { AskUserAnswer, AskUserDoc } from "./state";
export {
  Answer,
  type AnswerResult,
  type AskedQuestion,
  AskUserOutput,
  AskUserParameters,
  type AskUserState,
  type AskUserTimeout,
  Question,
  QuestionOption,
} from "./types";

export function createAskUserExtension(
  options: { timeout?: AskUserTimeout } = {},
) {
  return defineExtension({
    name: "ask-user",
    tools: [createAskUserTool(options.timeout)],
  });
}
