import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { assert, expect } from "vitest";
import { answer } from "../src/answer";
import { AskUserDoc } from "../src/state";
import type { Answer, Question } from "../src/types";
import type { Opened } from "./harness";
import "./matchers";

export const questions: Question[] = [
  {
    question: "Which database?",
    header: "Database",
    multiSelect: false,
    options: [
      { label: "Postgres", description: "Relational" },
      { label: "SQLite", description: "Embedded" },
    ],
  },
];

export async function state(opened: Opened) {
  return opened.harness.snapshot(AskUserDoc, opened.root.id, context);
}

export async function questionState(opened: Opened, questionId: string) {
  const current = await state(opened);
  return current?.questions[questionId];
}

export async function pending(opened: Opened) {
  await expect(opened).toHavePendingQuestion();
  const current = await state(opened);
  const entry = Object.entries(current?.questions ?? {}).find(
    ([, question]) => question.status === "pending",
  );
  assert(entry !== undefined, "a pending question should exist");
  return { questionId: entry[0], asked: entry[1] };
}

export function answers(...selections: string[][]): Answer[] {
  return questions.map((question, index) => ({
    question: question.question,
    header: question.header,
    selections: selections[index] ?? [],
  }));
}

export async function respond(
  opened: Opened,
  questionId: string,
  value: Answer[],
) {
  return answer(
    opened.harness,
    opened.root.id,
    { questionId, answers: value, author: "test-client" },
    context,
  );
}
