import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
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

describe("fetch_artifact", () => {
  it("copies a version into the environment as a working file", async () => {
    const dirs = await makeDirs();
    const opened = await open(
      [publishCall({ path: "report.md", title: "Sorting" }), DONE],
      { dirs },
    );
    await submit(opened);
    const state = await manifest(opened);
    const { artifactId } = firstArtifact(state);
    await rm(join(dirs.agent, "report.md"));
    opened.faux.appendResponses([
      fetchCall({ artifact: artifactId, path: "report.md" }),
      DONE,
    ]);
    await submit(opened, "Bring the report back");

    const workingCopy = await readUtf8(join(dirs.agent, "report.md"));
    expect(workingCopy).toBe("first report");
    const [result] = await toolResults(opened, "fetch_artifact");
    expect(result?.isError).toBe(false);
    expect(JSON.stringify(result?.content)).toContain("working file");
  });

  it("rejects unknown artifacts and versions", async () => {
    const dirs = await makeDirs();
    const opened = await open(
      [fetchCall({ artifact: "missing", path: "report.md" }), DONE],
      { dirs },
    );
    await submit(opened);
    const [result] = await toolResults(opened, "fetch_artifact");
    expect(result?.isError).toBe(true);
  });

  it("keeps large files byte-identical after publish and fetch", async () => {
    const dirs = await makeDirs();
    const chunks = Buffer.alloc(3 * 1_048_576 + 12345);
    for (let index = 0; index < chunks.length; index += 1) {
      chunks[index] = index % 251;
    }
    await writeFile(join(dirs.agent, "big.bin"), chunks);
    const opened = await open([publishCall({ path: "big.bin" }), DONE], {
      dirs,
      store: (storeDirs) => new NodeExecutionEnv({ cwd: storeDirs.store }),
    });
    await submit(opened);

    const state = await manifest(opened);
    const { artifactId, versions } = firstArtifact(state);
    expect(versions[0]?.size).toBe(chunks.length);
    const stored = await readFile(
      join(dirs.store, versions[0]?.storePath ?? ""),
    );
    expect(stored).toEqual(chunks);
    opened.faux.appendResponses([
      fetchCall({ artifact: artifactId, path: "copy.bin" }),
      DONE,
    ]);
    await submit(opened, "Fetch it back");
    const copy = await readFile(join(dirs.agent, "copy.bin"));
    expect(copy).toEqual(chunks);
  });
});
