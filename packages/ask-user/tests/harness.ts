import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  createModels,
  type FauxResponseStep,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineExtension,
  Harness,
  MemoryStorage,
  type ToolExecutionResult,
  wrapTool,
} from "@earendil-works/pi-durable";
import { afterEach } from "vitest";
import { createAskUserExtension } from "../src";
import { createAskUserTool } from "../src/tool";
import type { AskUserTimeout } from "../src/types";
import { questions } from "./questions";

const sourceModel = { provider: "faux", modelId: "source" };

export class RestartableMemoryStorage extends MemoryStorage {
  override close() {
    return Promise.resolve();
  }
}

export async function openHarness(
  responses: FauxResponseStep[] = [
    fauxAssistantMessage(fauxToolCall("ask_user", { questions }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("Done"),
  ],
  options: {
    storage?: MemoryStorage;
    timeout?: AskUserTimeout;
    now?: () => number;
    interruptBeforePark?: () => void;
    viaExtension?: boolean;
  } = {},
) {
  const faux = fauxProvider({ models: [{ id: "source" }] });
  faux.setResponses(responses);
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const askUser = createAskUserTool(options.timeout);
  const results: ToolExecutionResult[] = [];
  if (options.viaExtension) {
    registry.install(createAskUserExtension({ timeout: options.timeout }));
  } else {
    registry.install(defineExtension({ name: "ask-user", tools: [askUser] }));
  }
  registry.install(
    defineExtension({
      name: "ask-user-test-capture",
      wraps: [
        wrapTool(askUser, (base) => ({
          ...base,
          execute: async (args, api, executionContext) => {
            const result = await base.execute(args, api, executionContext);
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
  const storage = options.storage ?? new MemoryStorage();
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      now: options.now,
      settings: { retry: { enabled: false } },
    },
    context,
  );
  const root = await harness.root(context, { agent: { model: sourceModel } });
  return { harness, root, faux, storage, results };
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
