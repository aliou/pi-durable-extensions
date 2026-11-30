import {
  type ClassifierModel,
  type ClassifierResult,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ActivityRunOutcome } from "../src/index";

export const sourceModel = { provider: "faux", modelId: "source" };
export const summaryModel = { provider: "faux", modelId: "summary" };
export const classifierModel = { provider: "faux", modelId: "outcome" };

export const outcomeClassifier: ClassifierModel<"typesafe-system-one"> = {
  id: "outcome",
  name: "Outcome",
  provider: "faux",
  type: "classifier",
  api: "typesafe-system-one",
  baseUrl: "faux://outcome",
  input: ["text"],
  contextWindow: 32_000,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

export function classification(
  runOutcome: ActivityRunOutcome,
): ClassifierResult {
  return {
    api: "typesafe-system-one",
    provider: "faux",
    model: "outcome",
    answers: {
      runOutcome: {
        type: "choice",
        choice: runOutcome,
        probabilities: { [runOutcome]: 1 },
        confidence: 1,
      },
    },
    stopReason: "stop",
    timestamp: 0,
  };
}

export function summaryCall(summary: string) {
  return fauxAssistantMessage(fauxToolCall("set_summary", { summary }), {
    stopReason: "toolUse",
  });
}
