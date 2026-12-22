import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  openFauxHarness,
  RestartableMemoryStorage,
} from "@aliou/pi-durable-testing";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  type AssistantMessage,
  contentText,
  fauxAssistantMessage,
  fauxToolCall,
  type Context as ModelContext,
} from "@earendil-works/pi-ai";
import type { MemoryStorage } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { afterEach, expect, vi } from "vitest";
import {
  CadDesignsDoc,
  CadJobsDoc,
  CadRevisionDoc,
  createCadExtension,
} from "../src/index";

const STUB = join(import.meta.dirname, "cad-stub.mjs");
const RESPONSE_COUNT = 100;
const SETTLE_TIMEOUT = 120_000;

export type Request = { messages: string[] };
export type Actor = (
  request: Request,
  signal: AbortSignal | undefined,
) => AssistantMessage | Promise<AssistantMessage>;
export type Actors = { main: Actor; builder?: Actor; reviewer?: Actor };

export const say = (text: string) => fauxAssistantMessage(text);
export const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });

export function plate(options: { thickness: number; broken?: boolean }) {
  return `import build123d as bd
from cad import model

THICKNESS = model.param("thickness", ${options.thickness.toFixed(1)}, min=0.1, max=12, unit="mm")


@model
def plate():
    body = bd.Box(30, THICKNESS, 30)
    body.label = "plate"
    return ${options.broken ? "undefined_name" : "body"}


if __name__ == "__main__":
    plate()
`;
}

export const SUBMISSION = {
  script: "plate.py",
  model: "plate",
  summary: "SECRET-REASONING a plain plate",
  assumptions: ["SECRET-ASSUMPTION indoor use"],
  assembly: ["Print it standing up"],
  technology: "fdm",
  material: "pla",
};

export function workDirectory(request: Request): string {
  const brief = request.messages.find((text) => text.includes("Work only in"));
  const found = /Work only in (\S+)\. /.exec(brief ?? "")?.[1];
  if (found === undefined) throw new Error("The brief names no directory");
  return found;
}

function describe(input: ModelContext): Request {
  return {
    messages: input.messages
      .filter((message) => message.role !== "system")
      .map((message) => contentText(message.content)),
  };
}

let directory: string | undefined;
let opened: Awaited<ReturnType<typeof openFauxHarness>> | undefined;

afterEach(async () => {
  await opened?.harness.close(context);
  opened = undefined;
  if (directory !== undefined) {
    await rm(directory, { recursive: true, force: true });
  }
  directory = undefined;
});

export async function open(
  actors: Actors,
  options: { storage?: MemoryStorage } = {},
) {
  await chmod(STUB, 0o755);
  directory ??= await mkdtemp(join(tmpdir(), "cad-test-"));
  const cwd = directory;
  const requests = {
    main: [] as Request[],
    builder: [] as Request[],
    reviewer: [] as Request[],
  };
  const base = await openFauxHarness({
    storage: options.storage,
    env: () => new NodeExecutionEnv({ cwd }),
    responses: Array.from(
      { length: RESPONSE_COUNT },
      () => (input: ModelContext, request?: { signal?: AbortSignal }) => {
        const described = describe(input);
        const role = roleOf(described);
        requests[role].push(described);
        const actor = actors[role];
        if (actor === undefined) throw new Error(`Unexpected ${role} request`);
        return actor(described, request?.signal);
      },
    ),
    configure: (registry) => {
      registry.install(CodingTools);
      registry.install(
        createCadExtension({
          command: process.env.CAD_COMMAND?.split(" ") ?? [STUB],
        }),
      );
    },
  });
  opened = base;
  return { ...base, requests, cwd };
}

function roleOf(request: Request): keyof Actors {
  if (request.messages[0]?.startsWith("Review revision")) return "reviewer";
  return request.messages.some((text) =>
    text.startsWith("You are the CAD agent"),
  )
    ? "builder"
    : "main";
}

export type Opened = Awaited<ReturnType<typeof open>>;

export async function submit({ root }: Opened, content: string) {
  const submission = await root.submit({ type: "input", content }, context);
  await submission.wait(context);
}

export async function documents({ harness, root }: Opened) {
  const designs = await harness.snapshot(CadDesignsDoc, root.id, context);
  const jobs = await harness.snapshot(CadJobsDoc, root.id, context);
  return {
    designs: designs?.designs ?? {},
    jobs: Object.values(jobs?.jobs ?? {}),
  };
}

export async function offeredTools(
  { harness }: Opened,
  conversationId: Opened["root"]["id"],
) {
  const conversation = await harness.conversation(conversationId, context);
  const agent = await conversation?.agent(context);
  return (agent?.tools ?? []).map((tool) => tool.name).sort();
}

export async function revision({ harness, root }: Opened, key: string) {
  const found = await harness.snapshot(CadRevisionDoc, root.id, key, context);
  if (found === undefined) throw new Error("No such revision");
  return found;
}

export async function reports({ root }: Opened) {
  const page = await root.entries(
    { order: "ascending" },
    100,
    undefined,
    context,
  );
  return page.items
    .filter((entry) => entry.kind === "cad.report")
    .map((entry) => {
      const message = entry.model?.[0];
      return message === undefined ? "" : contentText(message.content);
    });
}

export async function waitForReports(current: Opened, count: number) {
  await vi.waitFor(
    async () => {
      const found = await reports(current);
      expect(found).toHaveLength(count);
    },
    { timeout: SETTLE_TIMEOUT, interval: 20 },
  );
  await current.root.waitForIdle(context);
}

export { context, RestartableMemoryStorage };
