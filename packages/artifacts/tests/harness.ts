import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openFauxHarness } from "@aliou/pi-durable-testing";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  type FauxResponseStep,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { ToolResultEntry } from "@earendil-works/pi-durable";
import type { FileSystem } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { afterEach, expect } from "vitest";
import {
  ArtifactsDoc,
  type ArtifactsState,
  createArtifactsExtension,
} from "../src/index";

const DONE = fauxAssistantMessage("Done");

function publishCall(args: {
  path: string;
  artifact?: string;
  title?: string;
}): FauxResponseStep {
  return fauxAssistantMessage(fauxToolCall("publish_artifact", args), {
    stopReason: "toolUse",
  });
}

function fetchCall(args: {
  artifact: string;
  version?: number;
  path: string;
}): FauxResponseStep {
  return fauxAssistantMessage(fauxToolCall("fetch_artifact", args), {
    stopReason: "toolUse",
  });
}

type Dirs = { agent: string; store: string };

async function makeDirs(): Promise<Dirs> {
  const base = await mkdtemp(join(tmpdir(), "artifacts-test-"));
  const dirs = { agent: join(base, "agent"), store: join(base, "store") };
  await mkdir(dirs.agent, { recursive: true });
  await mkdir(dirs.store, { recursive: true });
  await writeFile(join(dirs.agent, "report.md"), "first report", "utf8");
  return dirs;
}

let active: Awaited<ReturnType<typeof openFauxHarness>> | undefined;
let activeDirs: Dirs | undefined;

afterEach(async () => {
  await active?.harness.close(context);
  active = undefined;
  if (activeDirs !== undefined) {
    await rm(join(activeDirs.agent, ".."), { recursive: true, force: true });
    activeDirs = undefined;
  }
});

async function open(
  responses: FauxResponseStep[],
  options: {
    dirs: Dirs;
    store?: (dirs: Dirs) => FileSystem;
  },
) {
  const store = options.store?.(options.dirs);
  active = await openFauxHarness({
    responses,
    env: ({ cwd = "/" }) => new NodeExecutionEnv({ cwd }),
    agent: { cwd: options.dirs.agent },
    configure: (registry) => {
      registry.install(
        createArtifactsExtension(
          store === undefined ? {} : { store: () => store },
        ),
      );
    },
  });
  activeDirs = options.dirs;
  return active;
}

type Opened = NonNullable<typeof active>;

async function submit(opened: Opened, content = "Publish the report") {
  const submission = await opened.root.submit(
    { type: "input", content },
    context,
  );
  await submission.wait(context);
}

async function manifest(
  opened: Opened,
  conversationId = opened.root.id,
): Promise<Readonly<ArtifactsState> | undefined> {
  return opened.harness.snapshot(ArtifactsDoc, conversationId, context);
}

function firstArtifact(state: Readonly<ArtifactsState> | undefined) {
  const artifactId = Object.keys(state?.artifacts ?? {})[0] ?? "";
  expect(artifactId).not.toBe("");
  return {
    artifactId,
    versions: state?.artifacts[artifactId]?.versions ?? [],
  };
}

async function toolResults(
  openedOrConversation: Opened | Opened["root"],
  name: string,
) {
  const conversation =
    "root" in openedOrConversation
      ? openedOrConversation.root
      : openedOrConversation;
  const page = await conversation.entries({}, 100, undefined, context);
  return page.items
    .filter((entry) => entry.kind === ToolResultEntry.kind)
    .map((entry) => entry.model?.[0])
    .filter(
      (message): message is Extract<typeof message, { role: "toolResult" }> =>
        message?.role === "toolResult" && message.toolName === name,
    );
}

async function walkListing(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const listing: string[] = [];
  for (const entry of entries) {
    const child = join(dir, entry.name);
    if (entry.isDirectory()) {
      listing.push(child);
      const nested = await walkListing(child);
      listing.push(...nested);
    } else {
      listing.push(child);
    }
  }
  return listing;
}

async function storeListing(dir: string): Promise<string[]> {
  try {
    const listing = await walkListing(dir);
    return listing.map((path) => path.slice(dir.length + 1));
  } catch {
    return [];
  }
}

async function readUtf8(path: string): Promise<string> {
  return readFile(path, "utf8");
}

function heldEnv(cwd: string, hold: { value: boolean }) {
  return new HeldEnv(cwd, hold);
}

class HeldEnv extends NodeExecutionEnv {
  constructor(
    cwd: string,
    private readonly hold: { value: boolean },
  ) {
    super({ cwd });
  }

  override async openBinaryReader(
    path: string,
    options: { noFollow?: boolean } | undefined,
    callContext: Parameters<FileSystem["openBinaryReader"]>[2],
  ) {
    if (this.hold.value) {
      return new Promise<never>((_, reject) => {
        callContext.abortSignal?.addEventListener(
          "abort",
          () => reject(new Error("Interrupted")),
          { once: true },
        );
      });
    }
    return super.openBinaryReader(path, options, callContext);
  }
}

export {
  type Dirs,
  DONE,
  type FauxResponseStep,
  fetchCall,
  firstArtifact,
  heldEnv,
  makeDirs,
  manifest,
  type Opened,
  open,
  publishCall,
  readUtf8,
  storeListing,
  submit,
  toolResults,
};
