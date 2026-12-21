import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { describe, expect, it } from "vitest";
import {
  DONE,
  fetchCall,
  firstArtifact,
  makeDirs,
  manifest,
  open,
  publishCall,
  readUtf8,
  submit,
  toolResults,
} from "../tests/harness";
import { PrefixedFileSystem } from "./prefixed-file-system";

describe("store option", () => {
  it("stores files directly under a provided store and writes nothing to the agent's environment", async () => {
    const dirs = await makeDirs();
    const opened = await open([publishCall({ path: "report.md" }), DONE], {
      dirs,
      store: (storeDirs) => new NodeExecutionEnv({ cwd: storeDirs.store }),
    });
    await submit(opened);

    const state = await manifest(opened);
    const { artifactId, versions } = firstArtifact(state);
    expect(versions[0]?.storePath).toBe(
      `${opened.root.id}/${artifactId}/1/report.md`,
    );
    const bytes = await readUtf8(
      join(dirs.store, versions[0]?.storePath ?? ""),
    );
    expect(bytes).toBe("first report");
    const agentListing = await readFile(join(dirs.agent, "report.md"), "utf8");
    expect(agentListing).toBe("first report");
  });

  it("stores files under .artifacts in the agent's environment without a store", async () => {
    const dirs = await makeDirs();
    const opened = await open([publishCall({ path: "report.md" }), DONE], {
      dirs,
    });
    await submit(opened);

    const state = await manifest(opened);
    const { artifactId, versions } = firstArtifact(state);
    expect(versions[0]?.storePath).toBe(
      `${opened.root.id}/${artifactId}/1/report.md`,
    );
    const bytes = await readUtf8(
      join(dirs.agent, ".artifacts", versions[0]?.storePath ?? ""),
    );
    expect(bytes).toBe("first report");
  });

  it("stores files under the PrefixedFileSystem directory", async () => {
    const dirs = await makeDirs();
    const opened = await open([publishCall({ path: "report.md" }), DONE], {
      dirs,
      store: (storeDirs) =>
        new PrefixedFileSystem(
          new NodeExecutionEnv({ cwd: storeDirs.agent }),
          "deliverables",
        ),
    });
    await submit(opened);

    const state = await manifest(opened);
    const { artifactId, versions } = firstArtifact(state);
    expect(versions[0]?.storePath).toBe(
      `${opened.root.id}/${artifactId}/1/report.md`,
    );
    const bytes = await readUtf8(
      join(dirs.agent, "deliverables", versions[0]?.storePath ?? ""),
    );
    expect(bytes).toBe("first report");
  });
});

describe("forks", () => {
  it("diverges the manifest at the fork point and stores the fork's version under its conversation", async () => {
    const dirs = await makeDirs();
    const opened = await open(
      [publishCall({ path: "report.md", title: "Sorting" }), DONE],
      {
        dirs,
        store: (storeDirs) => new NodeExecutionEnv({ cwd: storeDirs.store }),
      },
    );
    await submit(opened);
    const parentState = await manifest(opened);
    const { artifactId } = firstArtifact(parentState);
    const page = await opened.root.entries(
      { order: "ascending" },
      100,
      undefined,
      context,
    );
    const forkPoint = page.items.at(-1)?.id;
    if (forkPoint === undefined) throw new Error("The transcript is empty");
    const fork = await opened.root.fork(
      forkPoint,
      { ownership: { kind: "ownerless" } },
      context,
    );

    const forkManifest = await manifest(opened, fork.id);
    expect(Object.keys(forkManifest?.artifacts ?? {})).toEqual([artifactId]);
    expect(forkManifest?.artifacts[artifactId]?.versions).toHaveLength(1);

    await rm(join(dirs.agent, "report.md"));
    opened.faux.appendResponses([
      fetchCall({ artifact: artifactId, version: 1, path: "report.md" }),
      DONE,
    ]);
    const fetchSubmission = await fork.submit(
      { type: "input", content: "Fetch the report" },
      context,
    );
    await fetchSubmission.wait(context);
    const [fetchResult] = await toolResults(fork, "fetch_artifact");
    expect(fetchResult?.isError).toBe(false);
    const fetched = await readUtf8(join(dirs.agent, "report.md"));
    expect(fetched).toBe("first report");

    await writeFile(join(dirs.agent, "report.md"), "fork report", "utf8");
    opened.faux.appendResponses([
      publishCall({ path: "report.md", artifact: artifactId }),
      DONE,
    ]);
    const publishSubmission = await fork.submit(
      { type: "input", content: "Publish the revision" },
      context,
    );
    await publishSubmission.wait(context);

    const forkAfter = await manifest(opened, fork.id);
    const forkVersions = forkAfter?.artifacts[artifactId]?.versions ?? [];
    expect(forkVersions.map((version) => version.version)).toEqual([1, 2]);
    const forkBytes = await readUtf8(
      join(dirs.store, forkVersions[1]?.storePath ?? ""),
    );
    expect(forkBytes).toBe("fork report");
    const afterFork = await manifest(opened);
    expect(afterFork).toEqual(parentState);
  });
});
