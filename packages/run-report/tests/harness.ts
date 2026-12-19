import {
  type FauxHarness,
  openFauxHarness,
  RestartableMemoryStorage,
} from "@aliou/pi-durable-testing";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type {
  ClassifierContext,
  ClassifierResult,
  FauxResponseStep,
} from "@earendil-works/pi-ai";
import type { MemoryStorage } from "@earendil-works/pi-durable";
import { afterEach, expect } from "vitest";
import {
  createRunReportExtension,
  type RunReportOptionsResolver,
} from "../src/index";
import {
  classification,
  classifierModel,
  outcomeClassifier,
  summaryModel,
} from "./models";

type OpenOptions = {
  storage?: MemoryStorage;
  model?: typeof summaryModel;
  classifier?: typeof classifierModel | null;
  instructions?: string;
  resolveConfiguration?: RunReportOptionsResolver;
  classify?: (
    input: ClassifierContext,
    signal: AbortSignal | undefined,
  ) => ClassifierResult | Promise<ClassifierResult>;
};

async function open(responses: FauxResponseStep[], options: OpenOptions = {}) {
  const classifications: ClassifierContext[] = [];
  const base = await openFauxHarness({
    responses,
    modelIds: ["source", "summary"],
    storage: options.storage,
    configure: (registry) => {
      registry.install(
        createRunReportExtension(
          options.resolveConfiguration ??
            (() => ({
              model: options.model ?? summaryModel,
              classifier:
                options.classifier === null
                  ? undefined
                  : (options.classifier ?? classifierModel),
              instructions: options.instructions,
            })),
        ),
      );
    },
  });
  const faux = base.faux;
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
  return { ...base, faux, classifications };
}

export { RestartableMemoryStorage };

export type Opened = FauxHarness & {
  classifications: ClassifierContext[];
};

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
