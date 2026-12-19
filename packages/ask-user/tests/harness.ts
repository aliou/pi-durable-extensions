import {
  openFauxHarness,
  RestartableMemoryStorage,
} from "@aliou/pi-durable-testing";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  type FauxResponseStep,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  defineExtension,
  type MemoryStorage,
  type ToolExecutionResult,
  wrapTool,
} from "@earendil-works/pi-durable";
import { afterEach } from "vitest";
import { createAskUserExtension } from "../src";
import { createAskUserTool } from "../src/tool";
import type { AskUserTimeoutResolver } from "../src/types";
import { questions } from "./questions";

export { RestartableMemoryStorage };

export async function openHarness(
  responses: FauxResponseStep[] = [
    fauxAssistantMessage(fauxToolCall("ask_user", { questions }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("Done"),
  ],
  options: {
    storage?: MemoryStorage;
    timeout?: AskUserTimeoutResolver;
    now?: () => number;
    interruptBeforePark?: () => void;
    viaExtension?: boolean;
  } = {},
) {
  const askUser = createAskUserTool(options.timeout);
  const results: ToolExecutionResult[] = [];
  const base = await openFauxHarness({
    responses,
    storage: options.storage,
    now: options.now,
    configure: (registry) => {
      if (options.viaExtension) {
        registry.install(createAskUserExtension({ timeout: options.timeout }));
      } else {
        registry.install(
          defineExtension({ name: "ask-user", tools: [askUser] }),
        );
      }
      registry.install(
        defineExtension({
          name: "ask-user-test-capture",
          wraps: [
            wrapTool(askUser, (wrapped) => ({
              ...wrapped,
              execute: async (args, api, executionContext) => {
                const result = await wrapped.execute(
                  args,
                  api,
                  executionContext,
                );
                if (result.kind === "sleep" && options.interruptBeforePark) {
                  options.interruptBeforePark();
                  await new Promise<never>((_resolve, reject) => {
                    executionContext.abortSignal?.addEventListener(
                      "abort",
                      () => reject(new Error("Interrupted before park")),
                      { once: true },
                    );
                  });
                }
                if (result.kind !== "sleep" && result.kind !== "wait")
                  results.push(result);
                return result;
              },
            })),
          ],
        }),
      );
    },
  });
  return { ...base, results };
}

export type Opened = Awaited<ReturnType<typeof openHarness>>;

let active: Opened | undefined;

export async function open(...args: Parameters<typeof openHarness>) {
  active = await openHarness(...args);
  return active;
}

afterEach(async () => {
  const opened = active;
  active = undefined;
  await opened?.harness.close(context);
});

export async function submit(opened: Opened) {
  return opened.root.submit(
    { type: "input", content: "Choose an option" },
    context,
  );
}
