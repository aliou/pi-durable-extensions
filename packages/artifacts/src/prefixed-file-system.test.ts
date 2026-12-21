import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Context,
  BACKGROUND_CONTEXT as context,
} from "@earendil-works/chord/context";
import {
  getOrThrow,
  type ListFilesOptions,
} from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { assert, describe, expect, it, onTestFinished } from "vitest";
import { PrefixedFileSystem } from "./prefixed-file-system";

class ListFilesEnv extends NodeExecutionEnv {
  readonly seen: string[] = [];

  async listFiles(
    path: string,
    _options: ListFilesOptions | undefined,
    _callContext: Context,
  ): Promise<{ ok: true; value: { entries: never[]; truncated: false } }> {
    this.seen.push(path);
    return { ok: true, value: { entries: [], truncated: false } };
  }
}

describe("PrefixedFileSystem", () => {
  async function makePrefixed() {
    const base = await mkdtemp(join(tmpdir(), "prefixed-fs-"));
    onTestFinished(() => rm(base, { recursive: true, force: true }));
    const wrapped = new NodeExecutionEnv({ cwd: base });
    return {
      base,
      wrapped,
      prefixed: new PrefixedFileSystem(wrapped, "store"),
    };
  }

  it("resolves relative paths under the prefix", async () => {
    const { base, prefixed } = await makePrefixed();
    await prefixed.writeFile("file.txt", "content", context);
    const written = await readFile(join(base, "store", "file.txt"), "utf8");
    expect(written).toBe("content");
  });

  it("passes absolute paths through unchanged", async () => {
    const { prefixed } = await makePrefixed();
    await prefixed.writeFile("file.txt", "content", context);
    const absolute = await prefixed.absolutePath("file.txt", context);
    const absolutePath = getOrThrow(absolute);
    const read = await prefixed.readBinaryFile(absolutePath, context);
    const bytes = getOrThrow(read);
    expect(bytes).toEqual(Buffer.from("content"));

    const created = await prefixed.createTempFile({ suffix: ".txt" }, context);
    const tempPath = getOrThrow(created);
    await prefixed.writeFile(tempPath, "temp", context);
    const tempRead = await prefixed.readTextFile(tempPath, context);
    const temp = getOrThrow(tempRead);
    expect(temp).toBe("temp");
  });

  it("keeps joinPath relative when its parts are relative", async () => {
    const { prefixed } = await makePrefixed();
    const joined = await prefixed.joinPath(["a", "b.txt"], context);
    expect(getOrThrow(joined)).toBe("a/b.txt");
  });

  it("keeps the wrapped file system's id", async () => {
    const { wrapped, prefixed } = await makePrefixed();
    expect(prefixed.id).toBe(wrapped.id);
  });

  it("uses an absolute directory as is", async () => {
    const base = await mkdtemp(join(tmpdir(), "prefixed-fs-abs-"));
    onTestFinished(() => rm(base, { recursive: true, force: true }));
    const wrappedDir = await mkdtemp(join(tmpdir(), "prefixed-fs-"));
    onTestFinished(() => rm(wrappedDir, { recursive: true, force: true }));
    const prefixed = new PrefixedFileSystem(
      new NodeExecutionEnv({ cwd: wrappedDir }),
      base,
    );
    expect(prefixed.cwd).toBe(base);
  });

  it("exposes listFiles only when the wrapped file system has it", async () => {
    const { prefixed } = await makePrefixed();
    expect(prefixed.listFiles).toBeUndefined();
    expect(prefixed.openFileSearch).toBeUndefined();
  });

  it("resolves listFiles paths under the prefix when the wrapped file system has it", async () => {
    const base = await mkdtemp(join(tmpdir(), "prefixed-fs-list-"));
    onTestFinished(() => rm(base, { recursive: true, force: true }));
    const wrapped = new ListFilesEnv({ cwd: base });
    const prefixed = new PrefixedFileSystem(wrapped, "store");
    assert(prefixed.listFiles, "the wrapper should expose listFiles");
    const listed = await prefixed.listFiles("relative/dir", undefined, context);
    expect(getOrThrow(listed).entries).toEqual([]);
    expect(wrapped.seen).toEqual([join(base, "store", "relative/dir")]);
  });
});
