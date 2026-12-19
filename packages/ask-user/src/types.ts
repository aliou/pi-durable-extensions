import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, TaskId } from "@earendil-works/pi-durable";
import {
  arr,
  bool,
  lit,
  obj,
  opt,
  type Static,
  str,
} from "@earendil-works/pi-schema";

export const QuestionOption = obj({
  label: str({ description: "Option name (1-5 words)" }),
  description: str({
    description: "Explanation of this choice with implications/trade-offs",
  }),
});

export const Question = obj({
  question: str({ description: "Complete question text ending with ?" }),
  header: str({
    description: "Short label (max 20 chars) shown as chip/tag",
    maxLength: 20,
  }),
  multiSelect: bool({
    description:
      "false for mutually exclusive choices, true when multiple selections make sense",
  }),
  options: arr(QuestionOption, {
    minItems: 2,
    maxItems: 4,
    description: "2-4 distinct choices",
  }),
});

export const AskUserParameters = obj({
  questions: arr(Question, {
    minItems: 1,
    maxItems: 4,
    description: "1-4 questions to present",
  }),
});

export const Answer = obj({
  question: str(),
  header: str(),
  selections: arr(str(), {
    description: "Selected option labels, or custom text entered as Other",
  }),
});

export const AskUserOutput = obj({
  questions: arr(Question),
  answers: arr(Answer, {
    description: "One answer per question; empty when cancelled or expired",
  }),
  cancelled: opt(
    lit(true, { description: "Set when the user dismissed the question" }),
  ),
  expired: opt(lit(true, { description: "Set when the deadline passed" })),
});

export type QuestionOption = Static<typeof QuestionOption>;
export type Question = Static<typeof Question>;
export type Answer = Static<typeof Answer>;
export type AskUserOutput = Static<typeof AskUserOutput>;

export type QuestionStatus = "pending" | "answered" | "cancelled" | "expired";

export type AskedQuestion = {
  taskId: TaskId;
  questions: Question[];
  status: QuestionStatus;
  answers?: Answer[];
  answeredBy?: string;
  askedAt: string;
  expiresAt?: string;
  settledAt?: string;
};

export type AskUserState = {
  questions: Record<string, AskedQuestion>;
};

export type AskUserTimeoutResolver = (
  input: { conversationId: ConversationId; questions: readonly Question[] },
  context: Context,
) => number | undefined | Promise<number | undefined>;

export type AnswerResult = "accepted" | "duplicate" | "not_found" | "invalid";
