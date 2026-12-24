import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { gate } from "@aliou/pi-durable-testing";
import { err, FileError } from "@earendil-works/pi-durable/env";
import { describe, expect, it } from "vitest";
import {
  attachCopy,
  COPY,
  context,
  erase,
  files,
  get,
  makeController,
  makeEnvironment,
  makeStore,
  OTHER_CONVERSATION,
  OTHER_COPY,
  put,
} from "../../tests/harness";

const TRAVEL = "topics/travel.md";
const LOCAL = `${COPY}/${TRAVEL}`;
const OTHER_LOCAL = `${OTHER_COPY}/${TRAVEL}`;
const COMPARISON = `${COPY}/.conflicts/${TRAVEL}`;
const OTHER_COMPARISON = `${OTHER_COPY}/.conflicts/${TRAVEL}`;

describe("materialization", () => {
  it("leaves an empty store empty", async () => {
    const store = await makeStore();
    const { memory, env } = await attachCopy(store);
    await memory.close(context);

    await expect(files(store)).resolves.toEqual([]);
    await expect(files(env)).resolves.toEqual([]);
  });

  it("copies only the listed store paths", async () => {
    const store = await makeStore({
      "MEMORY.md": "index",
      [TRAVEL]: "trains",
      "topics/deep/er/rail.md": "rail",
      "daily/2026-03-01.md": "note",
      "daily/2026-02-31.md": "impossible date",
      "preferences/tone.md": "brief",
      ".git/config": "git",
      ".env": "secret",
      "topics/data.json": "{}",
      "topics/.draft.md": "draft",
      "notes.md": "unrelated",
      ".conflicts/topics/travel.md": "stray",
    });
    const { env } = await attachCopy(store);

    await expect(files(env)).resolves.toEqual([
      `${COPY}/MEMORY.md`,
      `${COPY}/daily/2026-03-01.md`,
      `${COPY}/preferences/tone.md`,
      `${COPY}/topics/deep/er/rail.md`,
      LOCAL,
    ]);
  });
});

describe("file events", () => {
  it("carries changes both ways between two conversations without tool calls", {
    timeout: 60_000,
  }, async () => {
    const store = await makeStore({ [TRAVEL]: "one" });
    store.liveWatchers = true;
    const memory = makeController(store);
    const first = await makeEnvironment("first");
    const second = await makeEnvironment("second");
    first.liveWatchers = true;
    second.liveWatchers = true;
    await attachCopy(store, { memory, env: first });
    await attachCopy(store, {
      memory,
      env: second,
      conversationId: OTHER_CONVERSATION,
    });
    const poll = { timeout: 10_000, interval: 20 };

    await put(first, { [LOCAL]: "two" });
    await expect.poll(() => get(second, OTHER_LOCAL), poll).toBe("two");
    await put(second, { [`${OTHER_COPY}/topics/new/hotels.md`]: "quiet" });
    await expect
      .poll(() => get(first, `${COPY}/topics/new/hotels.md`), poll)
      .toBe("quiet");
    await erase(store, TRAVEL);
    await expect.poll(() => get(first, LOCAL), poll).toBeUndefined();
    await expect.poll(() => get(second, OTHER_LOCAL), poll).toBeUndefined();

    await memory.close(context);
    for (const side of [store, first, second]) {
      expect(side.listeners.size).toBe(0);
    }
  });

  it("passes a published edit to the other copies without a store event", async () => {
    const store = await makeStore({ [TRAVEL]: "one" });
    const { env, memory, copy } = await attachCopy(store);
    await attachCopy(store, {
      env,
      memory,
      conversationId: OTHER_CONVERSATION,
    });
    await put(env, { [LOCAL]: "two" });
    await copy.checkpoint(context);

    await expect.poll(() => get(env, OTHER_LOCAL)).toBe("two");
  });

  it("settles duplicate and echoed events without another write", async () => {
    const store = await makeStore({ [TRAVEL]: "one" });
    const { env, copy } = await attachCopy(store);
    await put(env, { [LOCAL]: "two" });
    env.changed(LOCAL, LOCAL);
    env.changed(`${COPY}/topics`);
    await copy.checkpoint(context);
    const published = store.renames.filter((path) => path.endsWith(TRAVEL));
    store.changed(TRAVEL);
    env.changed(LOCAL);
    await copy.checkpoint(context);

    await expect(get(store, TRAVEL)).resolves.toBe("two");
    expect(published).toEqual([`/store/${TRAVEL}`]);
    expect(store.renames.filter((path) => path.endsWith(TRAVEL))).toEqual(
      published,
    );
  });

  it("publishes a file replaced by an atomic save", async () => {
    const store = await makeStore({ [TRAVEL]: "one" });
    const { env, copy } = await attachCopy(store);
    await put(env, { [`${COPY}/topics/.travel.swp`]: "two" });
    const renamed = await env.exec(
      `mv ${COPY}/topics/.travel.swp ${COPY}/topics/travel.md`,
      undefined,
      context,
    );
    expect(renamed).toEqual({ ok: true, value: { exitCode: 0 } });
    await copy.checkpoint(context);

    await expect(get(store, TRAVEL)).resolves.toBe("two");
    await expect(files(store)).resolves.toEqual([TRAVEL]);
  });

  it("reports a stopped watcher, watches again and catches up", async () => {
    const store = await makeStore({ [TRAVEL]: "one" });
    const { env, copy, takeRejections } = await attachCopy(store);
    store.emit({
      kind: "failed",
      error: new FileError("unknown", "too many files"),
    });
    store.listeners.clear();
    await put(store, { "topics/late.md": "late" });
    await copy.checkpoint(context);

    const [rejection] = takeRejections();
    expect(rejection?.lines.join()).toContain("too many files");
    expect(store.listeners.size).toBe(1);
    await expect(get(env, `${COPY}/topics/late.md`)).resolves.toBe("late");
  });

  it("watches again once when several commands notice a stopped watcher", async () => {
    const store = await makeStore({ [TRAVEL]: "one" });
    const { memory, copy } = await attachCopy(store);
    store.emit({ kind: "failed", error: new FileError("unknown", "gone") });
    store.listeners.clear();
    await Promise.all([copy.checkpoint(context), copy.checkpoint(context)]);
    expect(store.listeners.size).toBe(1);

    await memory.close(context);
    expect(store.listeners.size).toBe(0);
  });

  it("keeps independent stores apart", async () => {
    const first = await makeStore({ [TRAVEL]: "one" }, "store-a");
    const second = await makeStore({}, "store-b");
    const { env, copy } = await attachCopy(first);
    const other = await attachCopy(second, {
      env: await makeEnvironment("other"),
    });
    await put(env, { [LOCAL]: "two" });
    await copy.checkpoint(context);
    await other.copy.checkpoint(context);

    await expect(files(second)).resolves.toEqual([]);
    await expect(files(other.env)).resolves.toEqual([]);
  });
});

describe("conflicts", () => {
  it("accepts one of two edits against the same base and preserves both versions of the other", async () => {
    const store = await makeStore({ [TRAVEL]: "base\n" });
    const memory = makeController(store);
    const first = await attachCopy(store, { memory });
    const second = await attachCopy(store, {
      memory,
      env: await makeEnvironment("second"),
      conversationId: OTHER_CONVERSATION,
    });
    await put(first.env, { [LOCAL]: "first\n" });
    await put(second.env, { [OTHER_LOCAL]: "second\n" });
    await first.copy.checkpoint(context);
    await second.copy.checkpoint(context);

    await expect(get(store, TRAVEL)).resolves.toBe("first\n");
    await expect(get(second.env, OTHER_LOCAL)).resolves.toBe("second\n");
    await expect(get(second.env, OTHER_COMPARISON)).resolves.toBe("first\n");

    await put(second.env, { [OTHER_LOCAL]: "first\nsecond\n" });
    await second.copy.checkpoint(context);
    await expect(get(store, TRAVEL)).resolves.toBe("first\nsecond\n");
    await expect(files(second.env)).resolves.toEqual([OTHER_LOCAL]);
    expect(second.copy.unsettledPaths()).toEqual([]);
  });

  it("rejects again when the store moves during resolution", async () => {
    const { store, env, copy, takeRejections } = await conflicted();
    await put(store, { [TRAVEL]: "remote 2" });
    store.changed(TRAVEL);
    await copy.checkpoint(context);
    await expect(get(env, COMPARISON)).resolves.toBe("remote");

    await put(env, { [LOCAL]: "merged with remote" });
    await copy.checkpoint(context);
    await expect(get(store, TRAVEL)).resolves.toBe("remote 2");
    await expect(get(env, LOCAL)).resolves.toBe("merged with remote");
    await expect(get(env, COMPARISON)).resolves.toBe("remote 2");
    expect(takeRejections()).toHaveLength(1);

    await put(env, { [LOCAL]: "merged with remote 2" });
    await copy.checkpoint(context);
    await expect(get(store, TRAVEL)).resolves.toBe("merged with remote 2");
  });

  it("does not take echoes or comparison edits as a resolution and restores the comparison copy", async () => {
    const { store, env, copy, takeRejections } = await conflicted();
    takeRejections();
    await put(env, { [COMPARISON]: "tampered" });
    env.changed(LOCAL);
    store.changed(TRAVEL);
    await copy.checkpoint(context);

    await expect(get(env, COMPARISON)).resolves.toBe("remote");
    await expect(get(store, TRAVEL)).resolves.toBe("remote");
    expect(copy.unsettledPaths()).toEqual([TRAVEL]);
    expect(takeRejections()).toEqual([]);
  });

  it("accepts the stored version without writing it again", async () => {
    const { store, env, copy } = await conflicted();
    const before = store.renames.filter((path) => path.endsWith(TRAVEL));
    await put(env, { [LOCAL]: "remote" });
    await copy.checkpoint(context);

    expect(copy.unsettledPaths()).toEqual([]);
    expect(store.renames.filter((path) => path.endsWith(TRAVEL))).toEqual(
      before,
    );
  });

  it("detects concurrent creation", async () => {
    const store = await makeStore();
    const { env, copy } = await attachCopy(store);
    await put(env, { [LOCAL]: "mine" });
    await put(store, { [TRAVEL]: "theirs" });
    await copy.checkpoint(context);

    await expect(get(store, TRAVEL)).resolves.toBe("theirs");
    await expect(get(env, LOCAL)).resolves.toBe("mine");
    await expect(get(env, COMPARISON)).resolves.toBe("theirs");
  });

  it("compares an edit with /dev/null when the store deleted the file", async () => {
    const store = await makeStore({ [TRAVEL]: "base" });
    const { env, copy, takeRejections } = await attachCopy(store);
    await put(env, { [LOCAL]: "mine" });
    await erase(store, TRAVEL);
    await copy.checkpoint(context);

    const [rejection] = takeRejections();
    expect(rejection?.lines).toContain(`diff -u /dev/null /workspace/${LOCAL}`);
    expect(rejection?.lines).toContain("The file does not exist in the store.");
    await expect(get(env, LOCAL)).resolves.toBe("mine");

    await put(env, { [LOCAL]: "mine, kept" });
    await copy.checkpoint(context);
    await expect(get(store, TRAVEL)).resolves.toBe("mine, kept");
  });

  it("treats recreating a locally deleted file as the resolving edit", async () => {
    const store = await makeStore({ [TRAVEL]: "base" });
    const { env, copy, takeRejections } = await attachCopy(store);
    await erase(env, LOCAL);
    await put(store, { [TRAVEL]: "remote" });
    await copy.checkpoint(context);

    const [rejection] = takeRejections();
    expect(rejection?.lines).toContain(
      `diff -u /workspace/${COMPARISON} /dev/null`,
    );
    await expect(get(env, LOCAL)).resolves.toBeUndefined();

    await put(env, { [LOCAL]: "recreated" });
    await copy.checkpoint(context);
    await expect(get(store, TRAVEL)).resolves.toBe("recreated");
  });

  it("suggests a diff that runs for paths needing shell quoting", async () => {
    const path = "topics/it's a trip.md";
    const store = await makeStore({ [path]: "base\n" });
    const { env, copy, takeRejections } = await attachCopy(store);
    await put(env, { [`${COPY}/${path}`]: "mine\n" });
    await put(store, { [path]: "theirs\n" });
    await copy.checkpoint(context);

    const [rejection] = takeRejections();
    const command = rejection?.lines.find((line) => line.startsWith("diff"));
    let output = "";
    const run = await env.exec(
      command ?? "",
      {
        onOutput: (text) => {
          output += text;
        },
      },
      context,
    );
    expect(run).toEqual({ ok: true, value: { exitCode: 1 } });
    expect(output).toContain("-theirs\n+mine\n");
  });

  it("keeps other files synchronizing", async () => {
    const { store, env, copy } = await conflicted();
    await put(env, { [`${COPY}/topics/food.md`]: "noodles" });
    await copy.checkpoint(context);

    await expect(get(store, "topics/food.md")).resolves.toBe("noodles");
    expect(copy.unsettledPaths()).toEqual([TRAVEL]);
  });

  it("does not overwrite a store edit that lands during publication", async () => {
    const store = await makeStore({ [TRAVEL]: "base" });
    const { env, copy } = await attachCopy(store);
    const read = store.openBinaryReader.bind(store);
    let reads = 0;
    store.openBinaryReader = async (path, options, readContext) => {
      if (path.endsWith(TRAVEL)) reads += 1;
      if (reads === 2) await put(store, { [TRAVEL]: "raced" });
      return read(path, options, readContext);
    };
    await put(env, { [LOCAL]: "mine" });
    await copy.checkpoint(context);

    await expect(get(store, TRAVEL)).resolves.toBe("raced");
    await expect(get(env, LOCAL)).resolves.toBe("mine");
    expect(copy.unsettledPaths()).toEqual([TRAVEL]);
  });

  it("does not let two copies in one environment publish over each other", async () => {
    const store = await makeStore({ [TRAVEL]: "base" });
    const { env, memory, copy } = await attachCopy(store);
    const second = await attachCopy(store, {
      env,
      memory,
      conversationId: OTHER_CONVERSATION,
    });
    await put(env, { [LOCAL]: "first", [OTHER_LOCAL]: "second" });
    const overlapped = gate();
    let publications = 0;
    let other: Promise<void> | undefined;
    store.beforeRename = async (destination) => {
      if (!destination.endsWith(TRAVEL)) return;
      publications += 1;
      if (publications > 1) {
        overlapped.resolve();
        return;
      }
      other = second.copy.checkpoint(context);
      await Promise.race([overlapped.promise, setTimeout(100)]);
    };
    await copy.checkpoint(context);
    await other;

    expect(publications).toBe(1);
    await expect(get(store, TRAVEL)).resolves.toBe("first");
    await expect(get(env, OTHER_LOCAL)).resolves.toBe("second");
    expect(copy.unsettledPaths()).toEqual([]);
    expect(second.copy.unsettledPaths()).toEqual([TRAVEL]);
  });

  it("publishes an edit made while the previous one was transferred", async () => {
    const store = await makeStore({ [TRAVEL]: "base" });
    const { env, copy } = await attachCopy(store);
    store.beforeRename = async (destination) => {
      if (!destination.endsWith(TRAVEL)) return;
      store.beforeRename = undefined;
      await put(env, { [LOCAL]: "second" });
    };
    await put(env, { [LOCAL]: "first" });
    await copy.checkpoint(context);

    await expect(get(store, TRAVEL)).resolves.toBe("second");
    expect(copy.unsettledPaths()).toEqual([]);
  });
});

describe("permissions", () => {
  it.each([
    { name: "preference edit", path: "preferences/tone.md", content: "loud" },
    { name: "new preference", path: "preferences/new.md", content: "mine" },
    { name: "daily note edit", path: "daily/2026-03-01.md", content: "mine" },
    { name: "state edit", path: ".dream/state.json", content: "{}" },
    { name: "index deletion", path: "MEMORY.md", content: undefined },
    { name: "topic deletion", path: TRAVEL, content: undefined },
  ])("restores a working agent's $name", async ({ path, content }) => {
    const store = await makeStore({
      "MEMORY.md": "index",
      [TRAVEL]: "trains",
      "preferences/tone.md": "brief",
      "daily/2026-03-01.md": "note",
      ".dream/state.json": "state",
    });
    const { env, copy, takeRejections } = await attachCopy(store);
    const before = await get(store, path);
    if (content === undefined) await erase(env, `${COPY}/${path}`);
    else await put(env, { [`${COPY}/${path}`]: content });
    await copy.checkpoint(context);

    await expect(get(store, path)).resolves.toBe(before);
    await expect(get(env, `${COPY}/${path}`)).resolves.toBe(before);
    const rejections = takeRejections();
    expect(rejections.map((rejection) => rejection.path)).toEqual([path]);
  });

  it.each([
    { path: "MEMORY.md", limit: 150, mode: "standard" as const },
    { path: "daily/2026-03-01.md", limit: 40, mode: "dreaming" as const },
  ])(
    "publishes $path up to $limit lines and keeps a longer draft local",
    async ({ path, limit, mode }) => {
      const store = await makeStore();
      const { env, copy, takeRejections } = await attachCopy(store, { mode });
      const full = "line\n".repeat(limit);
      await put(env, { [`${COPY}/${path}`]: full });
      await copy.checkpoint(context);
      await expect(get(store, path)).resolves.toBe(full);

      await put(env, { [`${COPY}/${path}`]: `${full}extra` });
      await copy.checkpoint(context);
      await copy.checkpoint(context);
      await expect(get(store, path)).resolves.toBe(full);
      await expect(get(env, `${COPY}/${path}`)).resolves.toBe(`${full}extra`);
      expect(takeRejections()).toHaveLength(1);
      expect(copy.unsettledPaths()).toEqual([path]);
    },
  );

  it("removes symbolic links without following them", async () => {
    const store = await makeStore({ [TRAVEL]: "trains" });
    const { env, copy, takeRejections } = await attachCopy(store);
    await put(env, { "outside/secret.md": "secret" });
    await erase(env, LOCAL);
    await symlink(
      join(env.directory, "outside/secret.md"),
      join(env.directory, LOCAL),
    );
    await symlink(
      join(env.directory, "outside"),
      join(env.directory, `${COPY}/topics/linked`),
    );
    await copy.checkpoint(context);

    await expect(files(store)).resolves.toEqual([TRAVEL]);
    await expect(get(store, TRAVEL)).resolves.toBe("trains");
    await expect(get(env, LOCAL)).resolves.toBe("trains");
    await expect(get(env, "outside/secret.md")).resolves.toBe("secret");
    const rejections = takeRejections();
    expect(rejections.map((rejection) => rejection.path).sort()).toEqual([
      "topics/linked",
      TRAVEL,
    ]);
  });

  it("recovers from a replaced parent directory", async () => {
    const store = await makeStore({ [TRAVEL]: "trains" });
    const { env, copy } = await attachCopy(store);
    await put(env, { "outside/travel.md": "secret" });
    await erase(env, `${COPY}/topics`);
    await symlink(
      join(env.directory, "outside"),
      join(env.directory, `${COPY}/topics`),
    );
    await copy.checkpoint(context);

    await expect(get(store, TRAVEL)).resolves.toBe("trains");
    await expect(get(env, LOCAL)).resolves.toBe("trains");
    await expect(get(env, "outside/travel.md")).resolves.toBe("secret");
  });

  it("refuses to read or write through a linked store directory", async () => {
    const store = await makeStore({ "elsewhere/travel.md": "secret" });
    await symlink(
      join(store.directory, "elsewhere"),
      join(store.directory, "topics"),
    );
    const { env, copy, takeRejections } = await attachCopy(store);
    await expect(files(env)).resolves.toEqual([]);
    await put(env, {
      [LOCAL]: "mine",
      [`${COPY}/topics/nested/new.md`]: "mine",
    });
    await copy.checkpoint(context);

    await expect(files(store)).resolves.not.toContain(
      "elsewhere/nested/new.md",
    );
    await expect(get(store, "elsewhere/travel.md")).resolves.toBe("secret");
    await expect(get(env, LOCAL)).resolves.toBe("mine");
    const [rejection] = takeRejections();
    expect(rejection?.lines.join()).toContain("symbolic link");
  });
});

describe("failed writes", () => {
  it("keeps the edit and its base until a retry succeeds", async () => {
    const store = await makeStore({ [TRAVEL]: "base" });
    const { env, copy, takeRejections } = await attachCopy(store);
    store.failWrites = /travel\.md$/;
    await put(env, { [LOCAL]: "mine" });
    await copy.checkpoint(context);
    await copy.checkpoint(context);
    await expect(get(env, LOCAL)).resolves.toBe("mine");
    await expect(get(store, TRAVEL)).resolves.toBe("base");
    expect(takeRejections()).toHaveLength(1);

    store.failWrites = undefined;
    await copy.checkpoint(context);
    await expect(get(store, TRAVEL)).resolves.toBe("mine");
    expect(copy.unsettledPaths()).toEqual([]);
    await expect(files(store)).resolves.toEqual([TRAVEL]);
  });

  it("reports an unreachable store once and catches up when it returns", async () => {
    const store = await makeStore({ [TRAVEL]: "base" });
    const { env, copy, takeRejections } = await attachCopy(store);
    const list = store.listDir;
    store.listDir = async (path) =>
      err(new FileError("unknown", "store offline", path));
    store.emit({ kind: "overflow" });
    await copy.checkpoint(context);
    expect(takeRejections()).toHaveLength(1);
    await copy.checkpoint(context);
    expect(takeRejections()).toEqual([]);

    store.listDir = list;
    await put(store, { "topics/late.md": "late" });
    await copy.checkpoint(context);
    await expect(get(env, `${COPY}/topics/late.md`)).resolves.toBe("late");
    expect(copy.unsettledPaths()).toEqual([]);
  });
});

async function conflicted() {
  const store = await makeStore({ [TRAVEL]: "base" });
  const attached = await attachCopy(store);
  await put(attached.env, { [LOCAL]: "mine" });
  await put(store, { [TRAVEL]: "remote" });
  await attached.copy.checkpoint(context);
  return { store, ...attached };
}
