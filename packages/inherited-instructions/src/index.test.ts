import { openFauxHarness } from "@aliou/pi-durable-testing";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai";
import {
  createRegistry,
  Harness,
  MemoryStorage,
  SystemEntry,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { vol } from "memfs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createInheritedInstructionsExtension,
  type ExtraFile,
  InheritedInstructions,
  PROJECT_INSTRUCTIONS_HEADER,
} from "./index";

vi.mock("node:fs");
vi.mock("node:fs/promises");

const model = { provider: "faux", modelId: "faux-1" };

beforeEach(() => {
  vol.reset();
});

function makeTree(files: Record<string, string>) {
  vol.fromJSON(files);
}

async function openHarness(root: string, extension = InheritedInstructions) {
  const { harness, root: conversation } = await openFauxHarness({
    responses: [fauxAssistantMessage("Done.")],
    env: ({ cwd = "/" }) => new NodeExecutionEnv({ cwd }),
    configure: (registry) => {
      registry.install(extension);
    },
    agent: { cwd: root },
  });
  return { conversation, harness };
}

type OpenHarness = Awaited<ReturnType<typeof openHarness>>;

async function submit(
  conversation: OpenHarness["conversation"],
  content: string,
) {
  const submission = await conversation.submit(
    { type: "input", content },
    context,
  );
  await submission.wait(context);
}

type SystemSections = Array<[string, string | null]>;

function sectionsOf(
  entry: Parameters<typeof SystemEntry.is>[0],
): SystemSections {
  const message = entry?.model?.[0];
  return message?.role === "system"
    ? Object.entries(message.sections ?? {})
    : [];
}

async function systemSections(
  conversation: OpenHarness["conversation"],
): Promise<SystemSections> {
  const entries: Parameters<typeof SystemEntry.is>[0][] = [];
  let page = await conversation.entries({}, 20, undefined, context);
  entries.push(...page.items);
  while (page.next !== undefined) {
    page = await conversation.entries({}, 20, page.next, context);
    entries.push(...page.items);
  }
  return [...entries]
    .reverse()
    .filter((entry) => SystemEntry.is(entry))
    .flatMap(sectionsOf);
}

async function projectInstructions(
  conversation: OpenHarness["conversation"],
): Promise<string> {
  const sections = await systemSections(conversation);
  const instructions = [...sections]
    .reverse()
    .find(([key]) => key === "project_instructions")?.[1];
  expect(sections).not.toHaveLength(0);
  expect(instructions).toBeDefined();
  return instructions as string;
}

describe("InheritedInstructions", () => {
  it("renders ancestor context files as a project instructions section", async () => {
    makeTree({
      "/repo/AGENTS.md": "repo rules",
      "/repo/packages/app/AGENTS.md": "app rules",
    });
    const { conversation, harness } = await openHarness("/repo/packages/app");
    await submit(conversation, "hi");

    const instructions = await projectInstructions(conversation);
    expect(instructions).toContain(PROJECT_INSTRUCTIONS_HEADER);
    expect(instructions).toContain(
      '<project_instructions path="/repo/AGENTS.md">\nrepo rules\n',
    );
    const indexOf = (rules: string) => {
      const index = instructions.indexOf(rules);
      expect(index).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(indexOf("repo rules")).toBeLessThan(indexOf("app rules"));
    await harness.close(context);
  });

  it("renders the section when the conversation spans more than one entry page", async () => {
    makeTree({ "/repo/AGENTS.md": "repo rules" });
    const { conversation, harness } = await openHarness("/repo");
    try {
      for (let index = 0; index < 25; index++) {
        await submit(conversation, `Question ${index}`);
      }

      const instructions = await projectInstructions(conversation);
      expect(instructions).toContain("repo rules");
    } finally {
      await harness.close(context);
    }
  });

  it("renders no section when the tree has no context files", async () => {
    makeTree({ "/repo/README.md": "readme" });
    const { conversation, harness } = await openHarness("/repo");
    await submit(conversation, "hi");

    const sections = await systemSections(conversation);
    expect(sections.some(([key]) => key === "project_instructions")).toBe(
      false,
    );
    await harness.close(context);
  });

  it("appends extra files after the inherited ones by default", async () => {
    makeTree({
      "/repo/AGENTS.md": "repo rules",
      "/shared/AGENTS.md": "other rules",
    });
    const { conversation, harness } = await openHarness(
      "/repo",
      createInheritedInstructionsExtension(() => ({
        extraFiles: [{ path: "/shared/AGENTS.md" }],
      })),
    );
    await submit(conversation, "hi");

    const instructions = await projectInstructions(conversation);
    const indexOf = (rules: string) => {
      const index = instructions.indexOf(rules);
      expect(index).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(indexOf("repo rules")).toBeLessThan(indexOf("other rules"));
    expect(instructions).toContain("/shared/AGENTS.md");
    await harness.close(context);
  });

  it("prepends extra files before the inherited ones", async () => {
    makeTree({
      "/repo/AGENTS.md": "repo rules",
      "/shared/AGENTS.md": "other rules",
    });
    const { conversation, harness } = await openHarness(
      "/repo",
      createInheritedInstructionsExtension(() => ({
        extraFiles: [{ path: "/shared/AGENTS.md", position: "prepend" }],
      })),
    );
    await submit(conversation, "hi");

    const instructions = await projectInstructions(conversation);
    const indexOf = (rules: string) => {
      const index = instructions.indexOf(rules);
      expect(index).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(indexOf("other rules")).toBeLessThan(indexOf("repo rules"));
    await harness.close(context);
  });

  it("resolves relative extra files against cwd and preserves their positions", async () => {
    makeTree({
      "/repo/AGENTS.md": "repo rules",
      "/repo/notes/extra.md": "extra rules",
      "/repo/shared/AGENTS.md": "shared rules",
    });
    const { conversation, harness } = await openHarness(
      "/repo",
      createInheritedInstructionsExtension(() => ({
        extraFiles: [
          { path: "notes/extra.md" },
          { path: "shared/AGENTS.md", position: "prepend" },
        ],
      })),
    );
    await submit(conversation, "hi");

    const instructions = await projectInstructions(conversation);
    const indexOf = (rules: string) => {
      const index = instructions.indexOf(rules);
      expect(index).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(indexOf("shared rules")).toBeGreaterThanOrEqual(0);
    expect(indexOf("shared rules")).toBeLessThan(indexOf("repo rules"));
    expect(indexOf("repo rules")).toBeLessThan(indexOf("extra rules"));
    expect(instructions).toContain('path="/repo/notes/extra.md"');
    await harness.close(context);
  });

  it("deduplicates normalized extra paths and inherited files", async () => {
    makeTree({ "/repo/AGENTS.md": "repo rules" });
    const { conversation, harness } = await openHarness(
      "/repo",
      createInheritedInstructionsExtension(() => ({
        extraFiles: [
          { path: "./AGENTS.md", position: "prepend" },
          { path: "notes/../AGENTS.md" },
        ],
      })),
    );
    await submit(conversation, "hi");

    const instructions = await projectInstructions(conversation);
    expect(instructions?.match(/repo rules/g)?.length).toBe(1);
    expect(
      instructions?.startsWith(
        `${PROJECT_INSTRUCTIONS_HEADER}\n\n<project_instructions path="/repo/AGENTS.md">`,
      ),
    ).toBe(true);
    await harness.close(context);
  });

  it("skips extra files that do not exist", async () => {
    makeTree({ "/repo/AGENTS.md": "repo rules" });
    const { conversation, harness } = await openHarness(
      "/repo",
      createInheritedInstructionsExtension(() => ({
        extraFiles: [{ path: "missing.md" }],
      })),
    );
    await submit(conversation, "hi");

    const instructions = await projectInstructions(conversation);
    expect(instructions).toContain("repo rules");
    expect(instructions).not.toContain("missing.md");
    await harness.close(context);
  });

  it("merges per-file positions and renders a shared file once", async () => {
    makeTree({
      "/repo/AGENTS.md": "repo rules",
      "/shared/global/AGENTS.md": "global rules",
      "/shared/style/AGENTS.md": "style rules",
    });
    const { conversation, harness } = await openHarness(
      "/repo",
      createInheritedInstructionsExtension(() => ({
        extraFiles: [
          { path: "/shared/global/AGENTS.md", position: "prepend" },
          { path: "/repo/AGENTS.md", position: "prepend" },
          { path: "/shared/style/AGENTS.md" },
        ],
      })),
    );
    await submit(conversation, "hi");

    const instructions = await projectInstructions(conversation);
    const indexOf = (rules: string) => {
      const index = instructions.indexOf(rules);
      expect(index).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(indexOf("global rules")).toBeLessThan(indexOf("repo rules"));
    expect(indexOf("repo rules")).toBeLessThan(indexOf("style rules"));
    expect(instructions?.match(/repo rules/g)?.length).toBe(1);
    await harness.close(context);
  });

  it("escapes path attributes without changing instruction contents", async () => {
    makeTree({ '/repo/a&b"c<d.md': "Keep <tags> & quotes" });
    const { conversation, harness } = await openHarness(
      "/repo",
      createInheritedInstructionsExtension(() => ({
        extraFiles: [{ path: 'a&b"c<d.md' }],
      })),
    );
    await submit(conversation, "hi");

    const instructions = await projectInstructions(conversation);
    expect(instructions).toContain('path="/repo/a&amp;b&quot;c&lt;d.md"');
    expect(instructions).toContain("Keep <tags> & quotes");
    await harness.close(context);
  });

  it("respects custom candidates and header", async () => {
    makeTree({ "/repo/NOTES.md": "note rules" });
    const { conversation, harness } = await openHarness(
      "/repo",
      createInheritedInstructionsExtension(() => ({
        candidates: ["NOTES.md"],
        header: "Notes:",
      })),
    );
    await submit(conversation, "hi");

    const instructions = await projectInstructions(conversation);
    expect(instructions).toContain("Notes:");
    expect(instructions).toContain("note rules");
    expect(instructions).not.toContain("AGENTS.md");
    await harness.close(context);
  });

  it("renders no section without an execution environment", async () => {
    makeTree({ "/repo/AGENTS.md": "repo rules" });
    const faux = fauxProvider();
    faux.setResponses([fauxAssistantMessage("Done.")]);
    const models = createModels();
    models.setProvider(faux.provider);
    const registry = createRegistry();
    registry.install(InheritedInstructions);
    const harness = await Harness.open(
      new MemoryStorage(),
      { models, registry },
      context,
    );
    try {
      const conversation = await harness.root(context, {
        agent: { model, cwd: "/repo" },
      });
      await submit(conversation, "hi");

      const sections = await systemSections(conversation);
      expect(sections.some(([key]) => key === "project_instructions")).toBe(
        false,
      );
    } finally {
      await harness.close(context);
    }
  });

  it("resolves the configuration on each render", async () => {
    makeTree({
      "/repo/AGENTS.md": "repo rules",
      "/shared/extra.md": "extra rules",
    });
    let configured: {
      candidates?: readonly string[];
      header?: string;
      extraFiles?: readonly ExtraFile[];
    } = {};
    const { conversation, harness } = await openHarness(
      "/repo",
      createInheritedInstructionsExtension(() => configured),
    );
    await submit(conversation, "first");

    const before = await projectInstructions(conversation);
    expect(before).toContain(PROJECT_INSTRUCTIONS_HEADER);
    expect(before).toContain("repo rules");
    expect(before).not.toContain("extra rules");

    configured = {
      header: "Notes:",
      extraFiles: [{ path: "/shared/extra.md", position: "prepend" }],
    };
    await submit(conversation, "second");
    const after = await projectInstructions(conversation);
    expect(after.startsWith("Notes:\n\n<project_instructions")).toBe(true);
    const indexOf = (rules: string) => {
      const index = after.indexOf(rules);
      expect(index).toBeGreaterThanOrEqual(0);
      return index;
    };
    expect(indexOf("extra rules")).toBeLessThan(indexOf("repo rules"));
    expect(after.match(/repo rules/g)?.length).toBe(1);

    configured = { candidates: ["MISSING.md"] };
    await submit(conversation, "third");
    const sections = await systemSections(conversation);
    expect(sections.at(-1)).toEqual(["project_instructions", null]);
    await harness.close(context);
  });

  it("drops the header line when the header is empty", async () => {
    makeTree({ "/repo/AGENTS.md": "repo rules" });
    const { conversation, harness } = await openHarness(
      "/repo",
      createInheritedInstructionsExtension(() => ({ header: "" })),
    );
    await submit(conversation, "hi");

    const instructions = await projectInstructions(conversation);
    expect(instructions.startsWith("<project_instructions")).toBe(true);
    expect(instructions).not.toContain(PROJECT_INSTRUCTIONS_HEADER);
    await harness.close(context);
  });
});
