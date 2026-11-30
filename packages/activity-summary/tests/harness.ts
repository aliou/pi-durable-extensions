import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  type ClassifierContext,
  type ClassifierResult,
  createModels,
  type FauxResponseStep,
  fauxProvider,
} from "@earendil-works/pi-ai";
import {
  createRegistry,
  Harness,
  MemoryStorage,
} from "@earendil-works/pi-durable";
import { afterEach, expect } from "vitest";
import { createActivitySummaryExtension } from "../src/index";
import {
  classification,
  classifierModel,
  outcomeClassifier,
  sourceModel,
  summaryModel,
} from "./models";

export class RestartableMemoryStorage extends MemoryStorage {
  override close() {
    return Promise.resolve();
  }
}

type OpenOptions = {
  storage?: MemoryStorage;
  model?: typeof summaryModel;
  classifier?: typeof classifierModel | null;
  instructions?: string;
  classify?: (
    input: ClassifierContext,
    signal: AbortSignal | undefined,
  ) => ClassifierResult | Promise<ClassifierResult>;
};

async function open(responses: FauxResponseStep[], options: OpenOptions = {}) {
  const faux = fauxProvider({
    models: [{ id: "source" }, { id: "summary" }],
  });
  faux.setResponses(responses);
  const classifications: ClassifierContext[] = [];
  faux.provider.getAllModels = () => [
    ...faux.provider.getModels(),
    outcomeClassifier,
  ];
  faux.provider.classify = async (_model, input, request) => {
    classifications.push(input);
    if (options.classify) {
      return options.classify(input, request?.signal);
    }
    return classification("done");
  };
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(
    createActivitySummaryExtension({
      model: options.model ?? summaryModel,
      classifier:
        options.classifier === null
          ? undefined
          : (options.classifier ?? classifierModel),
      instructions: options.instructions,
    }),
  );
  const storage = options.storage ?? new MemoryStorage();
  const harness = await Harness.open(
    storage,
    { models, registry, settings: { retry: { enabled: false } } },
    context,
  );
  const root = await harness.root(context, { agent: { model: sourceModel } });
  return { harness, root, faux, storage, classifications };
}

export type Opened = Awaited<ReturnType<typeof open>>;

export function harnessSuite() {
  let current: Opened | undefined;
  afterEach(async () => {
    if (current) await current.harness.close(context);
    current = undefined;
  });
  return {
    open: async (responses: FauxResponseStep[], options?: OpenOptions) => {
      current = await open(responses, options);
      return current;
    },
    close: async () => {
      if (current) await current.harness.close(context);
      current = undefined;
    },
  };
}

export async function submit(
  opened: Opened,
  content = "Fix connection timeouts",
) {
  const submission = await opened.root.submit(
    { type: "input", content },
    context,
  );
  await submission.wait(context);
}

export async function idle(opened: Opened) {
  await expect
    .poll(async () => {
      const inspection = await opened.harness.inspect(context);
      return inspection.tasks.length;
    })
    .toBe(0);
}
