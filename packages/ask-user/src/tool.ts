import {
  defineTool,
  type ToolExecutionResult,
} from "@earendil-works/pi-durable";
import { AskUserAnswer, AskUserDoc } from "./state";
import {
  type Answer,
  type AskedQuestion,
  type AskUserOutput,
  AskUserOutput as AskUserOutputSchema,
  AskUserParameters,
  type AskUserTimeoutResolver,
  type Question,
} from "./types";

const DESCRIPTION = `Gather user input through structured multiple-choice questions.

Present 1-4 questions, each with 2-4 predefined options.
Users can always choose "Other" to provide custom text.
Supports single-select or multi-select mode.

WHEN TO USE:
- Genuine ambiguity where no option is clearly better
- Irreversible actions (destructive changes, publishing, deploying)
- User explicitly asked to be consulted before deciding
- Multiple valid architectural approaches with real trade-offs

WHEN NOT TO USE:
- You can make a reasonable default choice -- just do it
- Low-stakes decisions (formatting, variable names, file organization)
- Yes/no confirmations for routine actions
- Information you could find by reading the codebase or docs

Prefer making a decision and letting the user correct you over asking. Most questions slow the user down more than a wrong guess.`;

function answered(
  questions: Question[],
  answers: Answer[],
): ToolExecutionResult {
  return {
    output: [
      {
        type: "text",
        text: answers
          .map((entry) => `${entry.header}: ${entry.selections.join(", ")}`)
          .join("\n"),
      },
    ],
    structuredOutput: { questions, answers },
    details: { questions, answers },
  };
}

function cancelled(
  questions: Question[],
  expired = false,
): ToolExecutionResult {
  const structuredOutput: AskUserOutput = {
    questions,
    answers: [],
    cancelled: true,
  };
  if (expired) structuredOutput.expired = true;
  return {
    output: [{ type: "text", text: "User cancelled" }],
    structuredOutput,
    details: { questions, answers: [], error: "cancelled" },
    isError: true,
  };
}

export function createAskUserTool(resolveTimeout?: AskUserTimeoutResolver) {
  return defineTool({
    name: "ask_user",
    description: DESCRIPTION,
    parameters: AskUserParameters,
    structuredOutputSchema: AskUserOutputSchema,
    executionMode: "sequential",
    replay: "safe",
    execute: async (args, api, context) => {
      const questionId = String(api.taskId);
      const signal = await api.readSignal(AskUserAnswer, questionId, context);
      if (signal?.kind === "value") {
        await api.commit(async (tx) => {
          const state = await tx.doc(AskUserDoc, api.conversationId);
          const asked = state.questions[questionId];
          if (asked === undefined) return;
          asked.status = "answered";
          asked.answers = signal.value.answers;
          asked.answeredBy = signal.value.author;
          asked.settledAt = new Date(api.now()).toISOString();
        }, context);
        return answered(args.questions, signal.value.answers);
      }
      if (signal !== undefined) {
        await api.commit(async (tx) => {
          const state = await tx.doc(AskUserDoc, api.conversationId);
          const asked = state.questions[questionId];
          if (asked === undefined) return;
          asked.status = "expired";
          asked.settledAt = new Date(api.now()).toISOString();
        }, context);
        return cancelled(args.questions, true);
      }

      const storedAskedAt = await api.memo<number>(
        "ask-user.asked-at",
        context,
      );
      let askedAt: number;
      let expiresAt: number | undefined;
      if (storedAskedAt !== undefined) {
        askedAt = storedAskedAt;
        expiresAt = await api.memo<number>("ask-user.expires-at", context);
      } else {
        const stored = await api.snapshot(
          AskUserDoc,
          api.conversationId,
          context,
        );
        const asked = stored?.questions[questionId];
        if (asked?.status === "pending") {
          askedAt = Date.parse(asked.askedAt);
          expiresAt =
            asked.expiresAt === undefined
              ? undefined
              : Date.parse(asked.expiresAt);
        } else {
          const timeoutMs =
            resolveTimeout === undefined
              ? undefined
              : await resolveTimeout(
                  {
                    conversationId: api.conversationId,
                    questions: args.questions,
                  },
                  context,
                );
          askedAt = await api.memo("ask-user.asked-at", api.now(), context);
          expiresAt =
            timeoutMs === undefined
              ? undefined
              : await api.memo(
                  "ask-user.expires-at",
                  askedAt + timeoutMs,
                  context,
                );
        }
      }
      await api.commit(async (tx) => {
        const state = await tx.doc(AskUserDoc, api.conversationId);
        const asked: AskedQuestion = {
          taskId: api.taskId,
          questions: args.questions,
          status: "pending",
          askedAt: new Date(askedAt).toISOString(),
        };
        if (expiresAt !== undefined)
          asked.expiresAt = new Date(expiresAt).toISOString();
        state.questions[questionId] = asked;
      }, context);
      return {
        kind: "sleep",
        signals: [AskUserAnswer.key(questionId)],
        until: expiresAt,
      };
    },
    cancel: async (_args, api, context) => {
      await api.commit(async (tx) => {
        const state = await tx.doc(AskUserDoc, api.conversationId);
        const asked = state.questions[String(api.taskId)];
        if (asked?.status !== "pending") return;
        asked.status = "cancelled";
        asked.settledAt = new Date(api.now()).toISOString();
      }, context);
    },
  });
}
