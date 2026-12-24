import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { describe, expect, it, onTestFinished } from "vitest";
import { TestEnvironment } from "../tests/environment";
import {
  attachCopy,
  bash,
  briefingOf,
  CONVERSATION,
  COPY,
  context,
  copyDirectory,
  DONE,
  erase,
  files,
  get,
  MEMORY,
  makeController,
  makeEnvironment,
  makeRoot,
  makeStore,
  OTHER_CONVERSATION,
  OTHER_COPY,
  openMemory,
  put,
  toolResults,
} from "../tests/harness";
import { createMemoryController } from "./index";

const TRAVEL = "topics/travel.md";
const SHARED = copyDirectory("shared-notes");
const OTHER = { conversationId: OTHER_CONVERSATION };

describe("working copies", () => {
  it("gives conversations on ordinary local environments readable directories of their own", {
    timeout: 60_000,
  }, async () => {
    const base = await makeRoot();
    const project = join(base, "project");
    const directory = join(project, ".memory");
    const storeRoot = join(base, "store");
    await mkdir(join(storeRoot, "topics"), { recursive: true });
    await mkdir(project);
    await writeFile(join(storeRoot, "topics/a.md"), "a");
    const memory = createMemoryController({
      resolve: () => ({
        store: new NodeExecutionEnv({ cwd: storeRoot }),
        directory,
      }),
      view: () => Promise.reject(new Error("unused")),
    });
    onTestFinished(() => memory.close(context));
    for (const conversationId of [CONVERSATION, OTHER_CONVERSATION]) {
      const env = new NodeExecutionEnv({ cwd: project });
      const target = { conversationId, env, extensions: [] };
      await memory.bind("standard", target, context);
    }

    await expect(readdir(directory)).resolves.toEqual(["1", "2"]);
    await writeFile(join(directory, "1/topics/a.md"), "from the first");
    await expect
      .poll(() => readFile(join(directory, "2/topics/a.md"), "utf8"), {
        timeout: 10_000,
        interval: 20,
      })
      .toBe("from the first");
  });

  it("shares one checkout between conversations using the same id until the last one leaves", async () => {
    const store = await makeStore({ [TRAVEL]: "base" });
    const env = await makeEnvironment("sandbox");
    const memory = makeController(store, { workingCopyId: "shared-notes" });
    const [first, second] = await Promise.all([
      attachCopy(store, { memory, env }),
      attachCopy(store, { memory, env, ...OTHER }),
    ]);
    await attachCopy(store, { memory, env });

    expect(second.copy).toBe(first.copy);
    expect(env.listeners.size).toBe(1);
    expect(store.listeners.size).toBe(1);
    expect(env.renames).toEqual([`/workspace/${SHARED}/${TRAVEL}`]);

    await memory.release(CONVERSATION, context);
    await memory.release(CONVERSATION, context);
    await put(env, { [`${SHARED}/${TRAVEL}`]: "still shared" });
    await second.copy.checkpoint(context);
    await expect(get(store, TRAVEL)).resolves.toBe("still shared");
    expect(env.listeners.size).toBe(1);

    await memory.release(OTHER_CONVERSATION, context);
    expect(env.listeners.size).toBe(0);
    expect(store.listeners.size).toBe(0);
    await expect(readdir(join(env.directory, "memory"))).resolves.toEqual([]);
  });

  it("recognizes a parent directory reached through a link as the same copy", async () => {
    const store = await makeStore({ [TRAVEL]: "base" });
    const env = await makeEnvironment("sandbox");
    await mkdir(join(env.directory, "memory"));
    await symlink(join(env.directory, "memory"), join(env.directory, "alias"));
    const memory = createMemoryController({
      resolve: ({ conversationId }) => ({
        store,
        directory:
          conversationId === CONVERSATION ? MEMORY : "/workspace/alias",
        workingCopyId: "shared-notes",
      }),
      view: () => Promise.reject(new Error("unused")),
    });
    const first = await attachCopy(store, { memory, env });
    const second = await attachCopy(store, { memory, env, ...OTHER });

    expect(second.copy).toBe(first.copy);
    expect(env.listeners.size).toBe(1);
  });

  it("refuses to share a copy across stores or extensions", async () => {
    const store = await makeStore({}, "store-a");
    const otherStore = await makeStore({}, "store-b");
    const env = await makeEnvironment("sandbox");
    const memory = createMemoryController({
      resolve: ({ conversationId }) => ({
        store: conversationId === CONVERSATION ? store : otherStore,
        directory: MEMORY,
        workingCopyId: "shared-notes",
      }),
      view: () => Promise.reject(new Error("unused")),
    });
    await attachCopy(store, { memory, env, mode: "dreaming" });
    await expect(
      attachCopy(otherStore, { memory, env, mode: "dreaming", ...OTHER }),
    ).rejects.toThrow("in use with another store or extension");

    const same = makeController(store, { workingCopyId: "same" });
    await attachCopy(store, { memory: same, env, mode: "dreaming" });
    await expect(
      attachCopy(store, { memory: same, env, ...OTHER }),
    ).rejects.toThrow("in use with another store or extension");
  });

  it.each(["", ".", "..", "a/b", "a\\b", "/a", ".conflicts", "a\0b"])(
    "rejects the working copy id %j",
    async (workingCopyId) => {
      const store = await makeStore();
      const env = await makeEnvironment("sandbox");
      const memory = makeController(store, { workingCopyId });

      await expect(attachCopy(store, { memory, env })).rejects.toThrow(
        "must be a single directory name",
      );
      await expect(readdir(env.directory)).resolves.toEqual([]);
    },
  );

  it.each([
    { directory: "/workspace", error: "must not contain" },
    { directory: "memory", error: "normalized absolute path" },
    { directory: "/workspace/memory/../other", error: "normalized absolute" },
  ])("rejects the directory $directory", async ({ directory, error }) => {
    const store = await makeStore();
    const memory = makeController(store, { directory });
    await expect(attachCopy(store, { memory })).rejects.toThrow(error);
  });

  it.each(["/workspace/memory", "/workspace/memory/store", "/workspace"])(
    "rejects a store at %s in the same file system",
    async (cwd) => {
      const env = await makeEnvironment("sandbox");
      const store = new TestEnvironment({
        id: "sandbox",
        prefix: "/workspace",
        directory: env.directory,
      });
      store.cwd = cwd;
      await expect(attachCopy(store, { env })).rejects.toThrow(
        "overlaps the store",
      );
    },
  );

  it.each([
    { name: "a sibling copy", target: `/workspace/${OTHER_COPY}` },
    { name: "a directory outside the root", target: "/workspace/project" },
  ])("refuses a copy directory linked to $name", async ({ target }) => {
    const store = await makeStore({ [TRAVEL]: "a" });
    const env = await makeEnvironment("sandbox");
    await put(env, {
      [`${OTHER_COPY}/${TRAVEL}`]: "sibling",
      [`project/${TRAVEL}`]: "project",
    });
    await symlink(env.real(target), join(env.directory, COPY));
    const before = await files(env);

    await expect(attachCopy(store, { env })).rejects.toThrow(
      "must be a plain directory",
    );
    await expect(files(env)).resolves.toEqual(before);
    expect(env.listeners.size).toBe(0);
  });

  it("leaves a directory alone that already holds someone else's files", async () => {
    const store = await makeStore({ [TRAVEL]: "a" });
    const env = await makeEnvironment("sandbox");
    await put(env, { [`${COPY}/${TRAVEL}`]: "mine", "memory/other.txt": "x" });
    const before = await files(env);

    await expect(attachCopy(store, { env })).rejects.toThrow(
      "already contains files that memory did not create",
    );
    await expect(files(env)).resolves.toEqual(before);
    await expect(get(env, `${COPY}/${TRAVEL}`)).resolves.toBe("mine");
    await expect(get(store, TRAVEL)).resolves.toBe("a");
  });
});

describe("a new live copy", () => {
  it("starts from the store and discards what an interrupted process left behind", async () => {
    const store = await makeStore({ [TRAVEL]: "base", "topics/gone.md": "x" });
    const { env } = await attachCopy(store);
    await put(env, {
      [`${COPY}/${TRAVEL}`]: "unsynchronized",
      [`${COPY}/topics/local.md`]: "local only",
      [`${COPY}/.conflicts/${TRAVEL}`]: "old comparison",
      "outside/keep.md": "keep",
    });
    await symlink(
      join(env.directory, "outside"),
      join(env.directory, `${COPY}/linked`),
    );
    await put(store, { [TRAVEL]: "newer" });
    await erase(store, "topics/gone.md");
    const { copy, takeRejections } = await attachCopy(store, { env });

    await expect(files(env)).resolves.toEqual([
      `${COPY}/${TRAVEL}`,
      "outside/keep.md",
    ]);
    await expect(get(env, `${COPY}/${TRAVEL}`)).resolves.toBe("newer");
    await expect(files(store)).resolves.toEqual([TRAVEL]);
    expect(copy.unsettledPaths()).toEqual([]);
    expect(takeRejections()).toEqual([]);
  });

  it("picks up a store change made during the checkout", async () => {
    const store = await makeStore({ [TRAVEL]: "base", "topics/z.md": "z" });
    const env = await makeEnvironment("sandbox");
    env.beforeRename = async (destination) => {
      if (!destination.endsWith("z.md")) return;
      env.beforeRename = undefined;
      await put(store, { [TRAVEL]: "changed meanwhile" });
      store.changed(TRAVEL);
    };
    const { copy } = await attachCopy(store, { env });

    await expect(get(env, `${COPY}/${TRAVEL}`)).resolves.toBe(
      "changed meanwhile",
    );
    expect(copy.unsettledPaths()).toEqual([]);
  });
});

describe("live settings", () => {
  async function openMovable() {
    const first = await makeStore({ [TRAVEL]: "one\n" }, "store-a");
    const second = await makeStore({ "MEMORY.md": "second index" }, "store-b");
    const settings = { store: first, directory: MEMORY };
    const opened = await openMemory({
      store: first,
      resolve: async () => ({ ...settings }),
    });
    return { first, second, settings, opened };
  }

  it("keeps the copy and the prompt while the effective settings stay the same", async () => {
    const { first, settings, opened } = await openMovable();
    await opened.say("One", DONE);
    const pinned = briefingOf(opened.requests.at(-1));
    settings.store = new TestEnvironment({
      id: first.id,
      prefix: first.prefix,
      directory: first.directory,
    });
    await opened.say("Two", bash(`echo two >> ${COPY}/${TRAVEL}`), DONE);

    expect(briefingOf(opened.requests.at(-1))).toBe(pinned);
    expect(first.listeners.size).toBe(1);
    expect(settings.store.listeners.size).toBe(0);
    await expect(get(first, TRAVEL)).resolves.toBe("one\ntwo\n");
  });

  it("publishes pending edits to the old store and moves to the new one", async () => {
    const { first, second, settings, opened } = await openMovable();
    await opened.say("One", DONE);
    await put(opened.env, { [`${COPY}/${TRAVEL}`]: "pending\n" });
    settings.store = second;
    settings.directory = "/workspace/elsewhere";
    await opened.say("Two", bash("cat elsewhere/1/MEMORY.md"), DONE);

    const briefing = briefingOf(opened.requests.at(-1));
    expect(briefing).toContain("Memory directory: /workspace/elsewhere/1\n");
    expect(briefing).toContain("second index");
    await expect(toolResults(opened)).resolves.toEqual([
      { isError: false, text: "second index" },
    ]);
    await expect(get(first, TRAVEL)).resolves.toBe("pending\n");
    await expect(files(second)).resolves.toEqual(["MEMORY.md"]);
    await expect(files(opened.env)).resolves.toEqual(["elsewhere/1/MEMORY.md"]);
    expect(first.listeners.size).toBe(0);
  });

  it("updates the prompt when only the store changes", async () => {
    const { second, settings, opened } = await openMovable();
    await opened.say("One", DONE);
    settings.store = second;
    await opened.say("Two", DONE);

    expect(briefingOf(opened.requests.at(-1))).toContain("second index");
  });

  it("keeps tools running and local edits in place when the old copy cannot be flushed", async () => {
    const { first, second, settings, opened } = await openMovable();
    await opened.say("One", DONE);
    first.failWrites = /travel\.md$/;
    await put(opened.env, { [`${COPY}/${TRAVEL}`]: "pending\n" });
    settings.store = second;
    await opened.say("Two", bash("echo ran > effect.txt"), DONE);

    const [noted] = await toolResults(opened);
    expect(noted?.isError).toBe(false);
    expect(noted?.text).toContain("Shared memory was not ready");
    expect(noted?.text).toContain("topics/travel.md: disk unavailable");
    await expect(get(opened.env, "effect.txt")).resolves.toBe("ran\n");
    await expect(get(opened.env, `${COPY}/${TRAVEL}`)).resolves.toBe(
      "pending\n",
    );

    first.failWrites = undefined;
    await opened.say("Three", bash(`cat ${COPY}/MEMORY.md`), DONE);
    const results = await toolResults(opened);
    expect(results.at(-1)).toEqual({ isError: false, text: "second index" });
    await expect(get(first, TRAVEL)).resolves.toBe("pending\n");
    await expect(files(second)).resolves.toEqual(["MEMORY.md"]);
  });

  it("keeps using the attached copy while the settings cannot be resolved", async () => {
    const store = await makeStore({ [TRAVEL]: "one\n" });
    let available = true;
    const opened = await openMemory({
      store,
      resolve: async () => {
        if (!available) throw new Error("settings unavailable");
        return { store, directory: MEMORY };
      },
    });
    await opened.say("One", DONE);
    available = false;
    await opened.say("Two", bash(`echo two > ${COPY}/${TRAVEL}`), DONE);
    available = true;
    await opened.say("Three", bash("echo three"), DONE);

    const [noted, resumed] = await toolResults(opened);
    expect(noted?.isError).toBe(false);
    expect(noted?.text).toContain("settings unavailable");
    expect(resumed).toEqual({ isError: false, text: "three\n" });
    await expect(get(store, TRAVEL)).resolves.toBe("two\n");
  });
});

describe("shutdown", () => {
  it("publishes pending edits, stops every watcher and leaves host environments alone", async () => {
    const store = await makeStore({ [TRAVEL]: "base" });
    const env = await makeEnvironment("sandbox");
    const cleaned: string[] = [];
    for (const side of [store, env]) {
      side.cleanup = async () => {
        cleaned.push(side.id);
      };
    }
    {
      await using memory = makeController(store);
      await attachCopy(store, { memory, env });
      await attachCopy(store, { memory, env, ...OTHER });
      await put(env, { [`${COPY}/${TRAVEL}`]: "last words" });
      await Promise.all([memory.close(context), memory.close(context)]);
      await expect(attachCopy(store, { memory, env })).rejects.toThrow(
        "Shared memory is closed",
      );
    }

    await expect(get(store, TRAVEL)).resolves.toBe("last words");
    await expect(files(env)).resolves.toEqual([]);
    expect([env.listeners.size, store.listeners.size]).toEqual([0, 0]);
    expect(cleaned).toEqual([]);
  });

  it("waits for a copy that is still being set up", async () => {
    const store = await makeStore({ [TRAVEL]: "base" });
    const env = await makeEnvironment("sandbox");
    const memory = makeController(store);
    const attaching = attachCopy(store, { memory, env });
    env.beforeRename = async () => {
      env.beforeRename = undefined;
      closing = memory.close(context);
    };
    let closing: Promise<void> | undefined;
    await attaching;
    await closing;

    expect([env.listeners.size, store.listeners.size]).toEqual([0, 0]);
    await expect(files(env)).resolves.toEqual([]);
  });

  it("reports unpublished edits, keeps them, and succeeds once they are corrected", async () => {
    const store = await makeStore({ [TRAVEL]: "base", "topics/b.md": "base" });
    const { env, memory, copy } = await attachCopy(store);
    await put(env, {
      [`${COPY}/${TRAVEL}`]: "mine",
      [`${COPY}/topics/b.md`]: "mine",
    });
    await put(store, { [TRAVEL]: "theirs" });
    store.failWrites = /b\.md$/;
    await expect(memory.close(context)).rejects.toThrow(
      "topics/b.md: disk unavailable; topics/travel.md: conflicts with the stored version",
    );
    expect([env.listeners.size, store.listeners.size]).toEqual([1, 1]);
    await expect(get(env, `${COPY}/${TRAVEL}`)).resolves.toBe("mine");

    store.failWrites = undefined;
    await put(env, { [`${COPY}/${TRAVEL}`]: "merged" });
    await memory.close(context);
    await expect(get(store, TRAVEL)).resolves.toBe("merged");
    await expect(get(store, "topics/b.md")).resolves.toBe("mine");
    await expect(files(env)).resolves.toEqual([]);
    expect(copy.unsettledPaths()).toEqual([]);
    expect([env.listeners.size, store.listeners.size]).toEqual([0, 0]);
  });

  it("keeps receiving store changes after a release fails on a conflict", async () => {
    const store = await makeStore({ [TRAVEL]: "base", "topics/b.md": "base" });
    const { env, memory, conversationId } = await attachCopy(store);
    await put(env, { [`${COPY}/${TRAVEL}`]: "mine" });
    await put(store, { [TRAVEL]: "theirs" });
    await expect(memory.release(conversationId, context)).rejects.toThrow(
      "topics/travel.md: conflicts with the stored version",
    );
    expect([env.listeners.size, store.listeners.size]).toEqual([1, 1]);

    await put(store, { "topics/b.md": "changed later" });
    store.changed("topics/b.md");
    await expect
      .poll(() => get(env, `${COPY}/topics/b.md`))
      .toBe("changed later");
    await expect(get(env, `${COPY}/${TRAVEL}`)).resolves.toBe("mine");
  });

  it("leaves no watcher behind when setup fails, and allows another attempt", async () => {
    const store = await makeStore({ [TRAVEL]: "base" });
    const env = await makeEnvironment("sandbox");
    const memory = makeController(store);
    const watch = store.watch;
    store.watch = () => Promise.reject(new Error("no watchers left"));
    await expect(attachCopy(store, { memory, env })).rejects.toThrow(
      "no watchers left",
    );
    expect(env.listeners.size).toBe(0);

    store.watch = watch;
    await attachCopy(store, { memory, env });
    await expect(get(env, `${COPY}/${TRAVEL}`)).resolves.toBe("base");
    await memory.close(context);
    expect(env.listeners.size).toBe(0);
  });
});
