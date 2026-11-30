import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { arr, compile } from "@earendil-works/pi-schema";
import { AskUserAnswer, AskUserDoc } from "./state";
import { Answer, type AnswerResult, type AskedQuestion } from "./types";

const isAnswers = compile(arr(Answer)).check;

function validAnswers(asked: AskedQuestion, answers: Answer[]) {
  if (answers.length !== asked.questions.length) return false;
  return asked.questions.every((question, index) => {
    const answer = answers[index];
    if (
      answer?.question !== question.question ||
      answer.header !== question.header
    )
      return false;
    if (answer.selections.length === 0) return false;
    if (!question.multiSelect && answer.selections.length !== 1) return false;
    if (new Set(answer.selections).size !== answer.selections.length)
      return false;
    if (answer.selections.includes("(none)")) {
      return question.multiSelect && answer.selections.length === 1;
    }
    return answer.selections.every(
      (selection) =>
        question.options.some((option) => option.label === selection) ||
        (selection.startsWith("Other: ") &&
          selection.slice("Other: ".length).trim().length > 0),
    );
  });
}

export async function answer(
  harness: Harness,
  conversationId: ConversationId,
  input: { questionId: string; answers: Answer[]; author: string },
  context: Context,
): Promise<AnswerResult> {
  const state = await harness.snapshot(AskUserDoc, conversationId, context);
  const asked = state?.questions[input.questionId];
  if (asked === undefined) return "not_found";
  if (asked.status !== "pending") return "duplicate";
  if (!isAnswers(input.answers) || !validAnswers(asked, input.answers))
    return "invalid";
  const result = await harness.signal(
    asked.taskId,
    AskUserAnswer,
    input.questionId,
    { answers: input.answers, author: input.author },
    context,
  );
  return result === "delivered" ? "accepted" : "duplicate";
}

export async function askUserResponder(
  harness: Harness,
  conversationId: ConversationId,
  response: {
    ref: string;
    value: JsonValue;
    author: string;
    requestId: string;
  },
  context: Context,
): Promise<AnswerResult> {
  const match = /^ask-user:(.+)$/.exec(response.ref);
  if (match?.[1] === undefined || !isAnswers(response.value)) return "invalid";
  return answer(
    harness,
    conversationId,
    {
      questionId: match[1],
      answers: response.value,
      author: response.author,
    },
    context,
  );
}
