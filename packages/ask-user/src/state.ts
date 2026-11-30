import { defineDoc, defineSignal } from "@earendil-works/pi-durable";
import { arr, obj, str } from "@earendil-works/pi-schema";
import { Answer, type AskUserState } from "./types";

export const AskUserDoc = defineDoc<AskUserState>({
  kind: "ask-user.questions",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ questions: {} }),
  checkpointWhen: () => false,
});

export const AskUserAnswer = defineSignal({
  name: "ask-user.answer",
  version: 1,
  schema: obj({ answers: arr(Answer), author: str() }),
});
