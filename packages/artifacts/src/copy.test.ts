import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { FileError, type FileSystem } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { describe, expect, it, onTestFinished } from "vitest";
import { copyFile } from "./copy";

async function tempDir(name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `artifacts-copy-${name}-`));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

class FailingAppendStore extends NodeExecutionEnv {
  override async appendFile(
    _path: string,
    _content: string | Uint8Array,
    _callContext: Parameters<FileSystem["appendFile"]>[2],
  ) {
    return {
      ok: false as const,
      error: new FileError("unknown", "Append failed"),
    };
  }
}

describe("copyFile", () => {
  it("copies a file between two file systems", async () => {
    const sourceDir = await tempDir("source");
    const destinationDir = await tempDir("destination");
    await writeFile(join(sourceDir, "report.md"), "hello", "utf8");
    const source = new NodeExecutionEnv({ cwd: sourceDir });
    const destination = new NodeExecutionEnv({ cwd: destinationDir });

    const copied = await copyFile(
      source,
      "report.md",
      destination,
      "report.md",
      context,
    );

    expect(copied).toEqual({ ok: true, value: "hello".length });
    const copiedBytes = await readFile(
      join(destinationDir, "report.md"),
      "utf8",
    );
    expect(copiedBytes).toBe("hello");
  });

  it("copies a file larger than one chunk", async () => {
    const sourceDir = await tempDir("source");
    const destinationDir = await tempDir("destination");
    const chunks = Buffer.alloc(2 * 1_048_576 + 17);
    for (let index = 0; index < chunks.length; index += 1) {
      chunks[index] = index % 253;
    }
    await writeFile(join(sourceDir, "big.bin"), chunks);
    const source = new NodeExecutionEnv({ cwd: sourceDir });
    const destination = new NodeExecutionEnv({ cwd: destinationDir });

    const copied = await copyFile(
      source,
      "big.bin",
      destination,
      "big.bin",
      context,
    );

    expect(copied).toEqual({ ok: true, value: chunks.length });
    const copiedBytes = await readFile(join(destinationDir, "big.bin"));
    expect(copiedBytes).toEqual(chunks);
  });

  it("fails with the source's error when the source is missing", async () => {
    const sourceDir = await tempDir("source");
    const destinationDir = await tempDir("destination");
    const source = new NodeExecutionEnv({ cwd: sourceDir });
    const destination = new NodeExecutionEnv({ cwd: destinationDir });

    const copied = await copyFile(
      source,
      "missing.md",
      destination,
      "report.md",
      context,
    );

    expect(copied.ok).toBe(false);
    const outcome = await readFile(
      join(destinationDir, "report.md"),
      "utf8",
    ).then(
      () => "present",
      (error: unknown) => String(error),
    );
    expect(outcome).toContain("ENOENT");
  });

  it("fails with the destination's error when appending fails", async () => {
    const sourceDir = await tempDir("source");
    const destinationDir = await tempDir("destination");
    await writeFile(join(sourceDir, "report.md"), "hello", "utf8");
    const source = new NodeExecutionEnv({ cwd: sourceDir });
    const destination = new FailingAppendStore({ cwd: destinationDir });

    const copied = await copyFile(
      source,
      "report.md",
      destination,
      "report.md",
      context,
    );

    expect(copied.ok).toBe(false);
    expect(copied.ok ? "" : copied.error.message).toBe("Append failed");
    const destinationBytes = await readFile(
      join(destinationDir, "report.md"),
      "utf8",
    );
    expect(destinationBytes).toBe("");
  });

  it("starts from an empty destination, so a rerun does not append to stale bytes", async () => {
    const sourceDir = await tempDir("source");
    const destinationDir = await tempDir("destination");
    await writeFile(join(sourceDir, "report.md"), "short", "utf8");
    await writeFile(
      join(destinationDir, "report.md"),
      "a much longer previous copy",
      "utf8",
    );
    const source = new NodeExecutionEnv({ cwd: sourceDir });
    const destination = new NodeExecutionEnv({ cwd: destinationDir });

    await copyFile(source, "report.md", destination, "report.md", context);

    const copiedBytes = await readFile(
      join(destinationDir, "report.md"),
      "utf8",
    );
    expect(copiedBytes).toBe("short");
  });
});
