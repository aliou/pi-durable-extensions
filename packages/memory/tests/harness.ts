import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openFauxHarness } from "@aliou/pi-durable-testing";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  type FauxResponseStep,
  fauxAssistantMessage,
  fauxToolCall,
  type Message,
} from "@earendil-works/pi-ai";
import {
  type Conversation,
  type ConversationId,
  type Extension,
  type Harness,
  type MemoryStorage,
  ToolResultEntry,
} from "@earendil-works/pi-durable";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { onTestFinished } from "vitest";
import {
  createDreamingExtension,
  createMemoryController,
  createMemoryExtension,
  type MemoryOptions,
  type MemorySettings,
} from "../src/index";
import type { MemoryMode } from "../src/types";
import { TestEnvironment } from "./environment";

export { context };
export const DONE = fauxAssistantMessage("Done");
export const MEMORY = "/workspace/memory";
export const CONVERSATION = 1 as ConversationId;
export const OTHER_CONVERSATION = 2 as ConversationId;
export const COPY = copyDirectory(CONVERSATION);
export const OTHER_COPY = copyDirectory(OTHER_CONVERSATION);

export function copyDirectory(id: ConversationId | string): string {
  return `memory/${id}`;
}

export async function makeRoot(): Promise<string> {
  const created = await mkdtemp(join(tmpdir(), "memory-test-"));
  onTestFinished(() => rm(created, { recursive: true, force: true }));
  return realpath(created);
}

export async function makeEnvironment(
  id: string,
  prefix = "/workspace",
): Promise<TestEnvironment> {
  const directory = await makeRoot();
  return new TestEnvironment({ id, prefix, directory });
}

export async function makeStore(
  files: Record<string, string> = {},
  id = "store",
): Promise<TestEnvironment> {
  const store = await makeEnvironment(id, "/store");
  await put(store, files);
  return store;
}

export async function put(
  env: TestEnvironment,
  files: Record<string, string>,
): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const target = join(env.directory, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
}

export async function get(
  env: TestEnvironment,
  path: string,
): Promise<string | undefined> {
  try {
    return await readFile(join(env.directory, path), "utf8");
  } catch {
    return undefined;
  }
}

export async function erase(env: TestEnvironment, path: string) {
  await rm(join(env.directory, path), { recursive: true, force: true });
}

export async function files(env: TestEnvironment): Promise<string[]> {
  const entries = await readdir(env.directory, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => !entry.isDirectory() && entry.name !== ".working-copy")
    .map((entry) =>
      join(entry.parentPath, entry.name).slice(env.directory.length + 1),
    )
    .sort();
}

export function makeController(
  store: TestEnvironment,
  settings: Partial<MemorySettings> = {},
) {
  return createMemoryController({
    resolve: async () => ({ store, directory: MEMORY, ...settings }),
    view: async () => ({
      head: undefined,
      entries: [],
      contributions: [],
      messages: [],
    }),
  });
}

export async function attachCopy(
  store: TestEnvironment,
  options: {
    env?: TestEnvironment;
    mode?: MemoryMode;
    conversationId?: ConversationId;
    memory?: ReturnType<typeof makeController>;
  } = {},
) {
  const env = await (options.env ?? makeEnvironment("sandbox"));
  const memory = options.memory ?? makeController(store);
  const conversationId = options.conversationId ?? CONVERSATION;
  const mode = options.mode ?? "standard";
  const copy = await memory.bind(
    mode,
    { conversationId, env, extensions: [] },
    context,
  );
  const takeRejections = () => copy.journal.take(conversationId);
  return { env, memory, conversationId, copy, takeRejections };
}

export type OpenMemoryOptions = {
  store: TestEnvironment;
  resolve?: MemoryOptions["resolve"];
  env?: TestEnvironment;
  mode?: MemoryMode;
  responses?: FauxResponseStep[];
  storage?: MemoryStorage;
  tools?: Extension;
};

export async function openMemory(options: OpenMemoryOptions) {
  const env = await (options.env ?? makeEnvironment("sandbox"));
  const requests: Message[][] = [];
  let harness: Harness | undefined;
  const memory = createMemoryController({
    resolve:
      options.resolve ?? (() => ({ store: options.store, directory: MEMORY })),
    view: async (conversationId, viewContext) => {
      const conversation = await harness?.conversation(
        conversationId,
        viewContext,
      );
      if (conversation === undefined) throw new Error("No conversation");
      return conversation.context(viewContext);
    },
  });
  const environments = new Map<ConversationId, TestEnvironment>();
  const standard = createMemoryExtension(memory);
  const dreaming = createDreamingExtension(memory);
  const extension = options.mode === "dreaming" ? dreaming : standard;
  const others = [
    createCodingTools(),
    ...(options.tools ? [options.tools] : []),
  ];
  const capture = (step: FauxResponseStep): FauxResponseStep => {
    return async (transcript, ...rest) => {
      requests.push(structuredClone([...transcript.messages]));
      return step instanceof Function ? step(transcript, ...rest) : step;
    };
  };
  const opened = await openFauxHarness({
    responses: (options.responses ?? []).map(capture),
    storage: options.storage,
    env: ({ conversationId }) => environments.get(conversationId) ?? env,
    configure: (registry) => {
      for (const other of others) registry.install(other);
      registry.install(standard);
      registry.install(dreaming);
    },
  });
  harness = opened.harness;
  await opened.root.configure({ extensions: [...others, extension] }, context);
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await opened.harness.close(context);
    await memory.close(context).catch(() => undefined);
  };
  onTestFinished(close);
  const createConversation = async (selected: Extension = extension) => {
    const { model } = await opened.root.agent(context);
    return opened.harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model, extensions: [...others, selected] },
      },
      context,
    );
  };
  const sayIn = async (
    conversation: Conversation,
    content: string,
    ...steps: FauxResponseStep[]
  ) => {
    opened.faux.appendResponses(steps.map(capture));
    const submission = await conversation.submit(
      { type: "input", content },
      context,
    );
    await submission.wait(context);
  };
  const say = (content: string, ...steps: FauxResponseStep[]) =>
    sayIn(opened.root, content, ...steps);
  return {
    ...opened,
    env,
    environments,
    memory,
    standard,
    dreaming,
    extension,
    others,
    requests,
    createConversation,
    say,
    sayIn,
    close,
  };
}

export type OpenedMemory = Awaited<ReturnType<typeof openMemory>>;

export function call(
  name: string,
  args: Record<string, string | string[]>,
): FauxResponseStep {
  return fauxAssistantMessage(fauxToolCall(name, args), {
    stopReason: "toolUse",
  });
}

export function bash(command: string): FauxResponseStep {
  return call("bash", { command });
}

export async function toolResults(
  opened: OpenedMemory,
  conversation: Conversation = opened.root,
) {
  const page = await conversation.entries({}, 200, undefined, context);
  return page.items
    .filter((entry) => entry.kind === ToolResultEntry.kind)
    .reverse()
    .flatMap((entry) => {
      const message = entry.model?.[0];
      if (message?.role !== "toolResult") return [];
      return [{ isError: message.isError, text: textOf(message.content) }];
    });
}

export function textOf(
  content: Extract<Message, { role: "toolResult" }>["content"],
): string {
  return content
    .map((item) => (item.type === "text" ? item.text : ""))
    .join("");
}

export function briefingOf(messages: readonly Message[] | undefined): string {
  const sections = (messages ?? []).flatMap((message) => {
    if (message.role !== "system") return [];
    const { memory, "memory-dreaming": dreaming } = message.sections ?? {};
    return [memory, dreaming].filter((text) => typeof text === "string");
  });
  return sections.at(-1) ?? "";
}
