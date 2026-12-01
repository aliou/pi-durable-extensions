import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  createModels,
  type FauxResponseStep,
  fauxProvider,
} from "@earendil-works/pi-ai";
import {
  createRegistry,
  Harness,
  type HarnessOptions,
  MemoryStorage,
  type ModelRef,
  type Registry,
} from "@earendil-works/pi-durable";

export class RestartableMemoryStorage extends MemoryStorage {
  override close() {
    return Promise.resolve();
  }
}

export type FauxHarnessOptions = {
  responses?: FauxResponseStep[];
  modelIds?: string[];
  storage?: MemoryStorage;
  now?: () => number;
  env?: HarnessOptions["env"];
  agent?: { model?: ModelRef; maxTurns?: number | null; cwd?: string };
  configure?: (registry: Registry) => void;
};

export type FauxHarness = {
  harness: Harness;
  root: Awaited<ReturnType<Harness["root"]>>;
  faux: ReturnType<typeof fauxProvider>;
  storage: MemoryStorage;
};

export async function openFauxHarness(
  options: FauxHarnessOptions = {},
): Promise<FauxHarness> {
  const faux = fauxProvider({
    models: (options.modelIds ?? ["source"]).map((id) => ({ id })),
  });
  faux.setResponses(options.responses ?? []);
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  options.configure?.(registry);
  const storage = options.storage ?? new MemoryStorage();
  const harness = await Harness.open(
    storage,
    {
      models,
      registry,
      now: options.now,
      env: options.env,
      settings: { retry: { enabled: false } },
    },
    context,
  );
  const root = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "source" }, ...options.agent },
  });
  return { harness, root, faux, storage };
}
