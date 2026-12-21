import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
import { FileError, type FileSystem } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { describe, expect, it } from "vitest";
import {
  DONE,
  firstArtifact,
  heldEnv,
  makeDirs,
  manifest,
  open,
  publishCall,
  readUtf8,
  storeListing,
  submit,
  toolResults,
} from "../tests/harness";
import { ArtifactsDoc, createArtifactsExtension } from "./index";

describe("publish_artifact", () => {
  it("publishes a new artifact with version 1, its bytes and meta.json", async () => {
    const dirs = await makeDirs();
    const opened = await open([publishCall({ path: "report.md" }), DONE], {
      dirs,
    });
    await submit(opened);

    const state = await manifest(opened);
    const { artifactId, versions } = firstArtifact(state);
    const record = versions[0];
    expect(record).toMatchObject({
      version: 1,
      title: "report.md",
      fileName: "report.md",
      mimeType: "text/markdown",
      size: "first report".length,
      sourcePath: "report.md",
      callId: expect.any(String),
      publishedAt: expect.any(String),
    });
    expect(record?.storePath).toBe(
      `${opened.root.id}/${artifactId}/1/report.md`,
    );

    const bytes = await readUtf8(
      join(dirs.agent, ".artifacts", record?.storePath ?? ""),
    );
    expect(bytes).toBe("first report");
    const metaText = await readUtf8(
      join(dirs.agent, ".artifacts", record?.storePath ?? "", "../meta.json"),
    );
    const meta = JSON.parse(metaText);
    expect(meta).toMatchObject({
      artifact: artifactId,
      conversationId: opened.root.id,
      version: 1,
      size: "first report".length,
    });
  });

  it("publishes a new version with the same id and keeps version 1's bytes", async () => {
    const dirs = await makeDirs();
    const opened = await open([publishCall({ path: "report.md" }), DONE], {
      dirs,
    });
    await submit(opened);
    const state = await manifest(opened);
    const { artifactId } = firstArtifact(state);
    await writeFile(join(dirs.agent, "report.md"), "second report", "utf8");
    opened.faux.appendResponses([
      publishCall({ path: "report.md", artifact: artifactId }),
      DONE,
    ]);
    await submit(opened, "Publish the revision");

    const afterRevision = await manifest(opened);
    const { versions } = firstArtifact(afterRevision);
    expect(versions.map((version) => version.version)).toEqual([1, 2]);
    expect(versions[1]?.storePath).not.toBe(versions[0]?.storePath);
    const base = join(dirs.agent, ".artifacts");
    const first = await readUtf8(join(base, versions[0]?.storePath ?? ""));
    expect(first).toBe("first report");
    const second = await readUtf8(join(base, versions[1]?.storePath ?? ""));
    expect(second).toBe("second report");
  });

  it("rejects an unknown artifact id without writing anything", async () => {
    const dirs = await makeDirs();
    const opened = await open(
      [publishCall({ path: "report.md", artifact: "missing" }), DONE],
      { dirs },
    );
    await submit(opened);

    const [result] = await toolResults(opened, "publish_artifact");
    expect(result?.isError).toBe(true);
    const state = await manifest(opened);
    expect(state?.artifacts ?? {}).toEqual({});
    const agentFiles = await storeListing(dirs.agent);
    expect(agentFiles.filter((path) => path.includes(".artifacts/"))).toEqual(
      [],
    );
  });

  it("returns an error and leaves the manifest unchanged when the copy fails partway, then succeeds on retry", async () => {
    const dirs = await makeDirs();
    const big = Buffer.alloc(2 * 1_048_576 + 11, 7);
    await writeFile(join(dirs.agent, "big.bin"), big);
    let appends = 0;
    class FailingAppendStore extends NodeExecutionEnv {
      override async appendFile(
        path: string,
        content: string | Uint8Array,
        callContext: Parameters<FileSystem["appendFile"]>[2],
      ) {
        appends += 1;
        if (appends === 2) {
          return {
            ok: false as const,
            error: new FileError("unknown", "Append failed"),
          };
        }
        return super.appendFile(path, content, callContext);
      }
    }
    const opened = await open([publishCall({ path: "big.bin" }), DONE], {
      dirs,
      store: () => new FailingAppendStore({ cwd: dirs.store }),
    });
    await submit(opened);

    const [result] = await toolResults(opened, "publish_artifact");
    expect(result?.isError).toBe(true);
    const afterFailure = await manifest(opened);
    expect(afterFailure?.artifacts ?? {}).toEqual({});
    opened.faux.appendResponses([publishCall({ path: "big.bin" }), DONE]);
    await submit(opened, "Publish again");

    const retried = await manifest(opened);
    const { versions } = firstArtifact(retried);
    expect(versions.map((version) => version.version)).toEqual([1]);
    const stored = await readFile(
      join(dirs.store, versions[0]?.storePath ?? ""),
    );
    expect(stored).toEqual(big);
  });

  it("reruns an interrupted publish into one manifest version and one set of store files", {
    timeout: 60_000,
  }, async () => {
    const dirs = await makeDirs();
    const hold = { value: true };
    const storage = new RestartableMemoryStorage();
    const build = (responses: FauxResponseStep[]) =>
      openFauxHarness({
        responses,
        storage,
        env: ({ cwd = "/" }) => heldEnv(cwd, hold),
        agent: { cwd: dirs.agent },
        configure: (registry) => {
          registry.install(createArtifactsExtension());
        },
      });
    let opened = await build([publishCall({ path: "report.md" })]);
    try {
      await opened.root.submit(
        { type: "input", content: "Publish the report" },
        context,
      );
      await expect
        .poll(async () => storeListing(join(dirs.agent, ".artifacts")), {
          interval: 10,
          timeout: 10_000,
        })
        .toHaveLength(3);
      await opened.harness.close(context);
      hold.value = false;
      opened = await build([DONE]);
      opened.harness.resume();
      await expect
        .poll(
          async () => {
            const state = await manifest(opened);
            return state?.artifacts;
          },
          { interval: 10, timeout: 10_000 },
        )
        .toBeDefined();

      const state = await manifest(opened);
      const { artifactId, versions } = firstArtifact(state);
      expect(versions.map((version) => version.version)).toEqual([1]);
      const storedFiles = await storeListing(join(dirs.agent, ".artifacts"));
      expect(storedFiles).toEqual([
        String(opened.root.id),
        `${opened.root.id}/${artifactId}`,
        `${opened.root.id}/${artifactId}/1`,
        `${opened.root.id}/${artifactId}/1/meta.json`,
        `${opened.root.id}/${artifactId}/1/report.md`,
      ]);
      const stored = await readUtf8(
        join(dirs.agent, ".artifacts", versions[0]?.storePath ?? ""),
      );
      expect(stored).toBe("first report");
    } finally {
      hold.value = false;
      await opened.harness.close(context);
    }
  });

  it("publishes a file with no known extension as application/octet-stream", async () => {
    const dirs = await makeDirs();
    await writeFile(join(dirs.agent, "dataset"), "1,2,3", "utf8");
    const opened = await open([publishCall({ path: "dataset" }), DONE], {
      dirs,
    });
    await submit(opened);

    const state = await manifest(opened);
    const { versions } = firstArtifact(state);
    expect(versions[0]?.mimeType).toBe("application/octet-stream");
  });

  it("serializes two publishes of one artifact in a single round", async () => {
    const dirs = await makeDirs();
    const opened = await open([], { dirs });
    const artifactId = await seedArtifact(opened);
    opened.faux.appendResponses([
      fauxAssistantMessage(
        [
          fauxToolCall("publish_artifact", {
            path: "report.md",
            artifact: artifactId,
          }),
          fauxToolCall("publish_artifact", {
            path: "report.md",
            artifact: artifactId,
          }),
        ],
        { stopReason: "toolUse" },
      ),
      DONE,
    ]);
    await submit(opened);

    const state = await manifest(opened);
    const { versions } = firstArtifact(state);
    expect(versions.map((version) => version.version)).toEqual([1, 2, 3]);
    const results = await toolResults(opened, "publish_artifact");
    expect(results.map((result) => result.isError)).toEqual([false, false]);
  });

  it("returns the published version when the same call runs again after the source changed", async () => {
    const dirs = await makeDirs();
    const opened = await open(
      [
        fauxAssistantMessage(
          fauxToolCall(
            "publish_artifact",
            { path: "report.md" },
            { id: "same-call" },
          ),
          { stopReason: "toolUse" },
        ),
        DONE,
      ],
      { dirs },
    );
    await submit(opened);
    const state = await manifest(opened);
    const { artifactId, versions } = firstArtifact(state);
    expect(versions).toHaveLength(1);

    await writeFile(join(dirs.agent, "report.md"), "second report", "utf8");
    opened.faux.appendResponses([
      fauxAssistantMessage(
        fauxToolCall(
          "publish_artifact",
          { path: "report.md", artifact: artifactId },
          { id: "same-call" },
        ),
        { stopReason: "toolUse" },
      ),
      DONE,
    ]);
    await submit(opened, "Publish the revision");

    const after = await manifest(opened);
    const { versions: rerunVersions } = firstArtifact(after);
    expect(rerunVersions).toEqual(versions);
    const rerunBytes = await readUtf8(
      join(dirs.agent, ".artifacts", rerunVersions[0]?.storePath ?? ""),
    );
    expect(rerunBytes).toBe("first report");
    const results = await toolResults(opened, "publish_artifact");
    const result = results.at(-1);
    expect(result?.isError).toBe(false);
    expect(JSON.stringify(result?.details)).toContain('"version":1');
  });
});

async function seedArtifact(
  opened: Awaited<ReturnType<typeof openFauxHarness>>,
) {
  const seedId = crypto.randomUUID();
  await opened.root.commit(async (tx) => {
    const state = await tx.doc(ArtifactsDoc, opened.root.id);
    state.artifacts[seedId] = {
      versions: [
        {
          version: 1,
          title: "Seeded",
          fileName: "report.md",
          mimeType: "text/markdown",
          size: 0,
          storePath: "seed/report.md",
          sourcePath: "seed/report.md",
          callId: "seed-call",
          publishedAt: new Date(0).toISOString(),
        },
      ],
    };
  }, context);
  return seedId;
}
