import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { TestEnvironment } from "../../tests/environment";
import {
  bash,
  briefingOf,
  COPY,
  context,
  copyDirectory,
  DONE,
  erase,
  files,
  get,
  makeStore,
  type OpenedMemory,
  openMemory,
  put,
  toolResults,
} from "../../tests/harness";
import type { DreamState } from "./state";

const STATE = ".dream/state.json";
const PAST = "2026-01-05T08:00:00Z";
const GARDEN = {
  "topics/bees.md": "bees\n",
  "topics/roses.md": "roses\n",
  "topics/soil.md": "soil\n",
};

function sha(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

function hashes(contents: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(contents).map(([path, content]) => [path, sha(content)]),
  );
}

async function openDream(store: TestEnvironment) {
  const opened = await openMemory({ store, mode: "dreaming" });
  await opened.say("Maintain the shared memory.", DONE);
  const briefing = briefingOf(opened.requests.at(-1));
  const cutoff = /^Review cutoff: (.+)$/m.exec(briefing)?.[1] ?? "";
  return { opened, briefing, cutoff };
}

function save(state: unknown, copy = COPY) {
  const text = typeof state === "string" ? state : JSON.stringify(state);
  return bash(
    `mkdir -p ${copy}/.dream && cat > ${copy}/${STATE} <<'EOF'\n${text}\nEOF`,
  );
}

async function run(opened: OpenedMemory, step: ReturnType<typeof bash>) {
  await opened.say("Continue", step, DONE);
  const results = await toolResults(opened);
  const result = results.at(-1);
  if (result === undefined) throw new Error("No tool result");
  return result;
}

async function stored(store: TestEnvironment): Promise<DreamState> {
  const text = await get(store, STATE);
  return JSON.parse(text ?? "null");
}

function selection(briefing: string): string[] {
  const [, list = ""] = briefing.split("Topic files to verify:\n");
  const [paths = ""] = list.split("\n\n");
  return paths.split("\n").map((line) => line.slice(2));
}

describe("a maintenance run", () => {
  it("uses ordinary files to verify, take notes, remove a duplicate and save state", async () => {
    const store = await makeStore({
      ...GARDEN,
      "topics/soil-copy.md": "soil\n",
      "MEMORY.md": "[soil](topics/soil-copy.md)\n",
      [STATE]: JSON.stringify({
        lastRun: PAST,
        checked: { "topics/roses.md": PAST },
        unverified: { "topics/bees.md": PAST },
      }),
    });
    const { opened, briefing, cutoff } = await openDream(store);
    expect(briefing).toContain("# Memory maintenance");
    expect(briefing).toContain(`Previous run: ${PAST}\n`);
    expect(briefing).toContain("Topic removals left: 3\n");
    const { tools } = await opened.root.agent(context);
    expect(tools.map(({ name }) => name).sort()).toEqual([
      "bash",
      "edit",
      "read",
      "write",
    ]);

    const edited = await run(
      opened,
      bash(
        `cd ${COPY} && mkdir -p daily && echo 'Two gardeners asked about soil.' > daily/2026-03-05.md && echo '[soil](topics/soil.md)' > MEMORY.md && rm topics/soil-copy.md`,
      ),
    );
    expect(edited).toEqual({ isError: false, text: "" });
    const saved = await run(
      opened,
      save({
        lastRun: cutoff,
        checked: { "topics/roses.md": PAST, "topics/bees.md": cutoff },
        unverified: { "topics/roses.md": cutoff },
      }),
    );

    expect(saved).toEqual({ isError: false, text: "" });
    await expect(stored(store)).resolves.toEqual({
      lastRun: cutoff,
      checked: { "topics/roses.md": PAST, "topics/bees.md": cutoff },
      unverified: { "topics/roses.md": cutoff },
      inventory: hashes(GARDEN),
    });
    const published = await get(store, STATE);
    await expect(get(opened.env, `${COPY}/${STATE}`)).resolves.toBe(published);
    await expect(files(store)).resolves.toEqual([
      STATE,
      "MEMORY.md",
      "daily/2026-03-05.md",
      ...Object.keys(GARDEN),
    ]);
    await expect(get(store, "MEMORY.md")).resolves.toBe(
      "[soil](topics/soil.md)\n",
    );
  });

  it("does not create state by reading", async () => {
    const store = await makeStore(GARDEN);
    const { opened, briefing } = await openDream(store);
    await run(opened, bash(`cat ${COPY}/topics/bees.md`));

    expect(selection(briefing)).toEqual(Object.keys(GARDEN));
    await expect(files(store)).resolves.toEqual(Object.keys(GARDEN));
  });

  it("puts changed files the run did not review first in the next one", async () => {
    const paths = Array.from(
      { length: 27 },
      (_, index) => `topics/${String(index).padStart(2, "0")}.md`,
    );
    const each = (value: string) =>
      Object.fromEntries(paths.map((path) => [path, value]));
    const store = await makeStore({
      ...each("two"),
      [STATE]: JSON.stringify({
        lastRun: PAST,
        checked: each(PAST),
        unverified: {},
        inventory: hashes(each("one")),
      }),
    });
    const first = await openDream(store);
    const selected = selection(first.briefing);
    expect(selected).toEqual(paths.slice(0, 25));
    const reviewed = Object.fromEntries(
      selected.map((path) => [path, first.cutoff]),
    );
    const saved = await run(
      first.opened,
      save({
        lastRun: first.cutoff,
        checked: { ...each(PAST), ...reviewed },
        unverified: {},
      }),
    );
    expect(saved).toEqual({ isError: false, text: "" });
    await first.opened.close();
    const second = await openDream(store);

    expect(selection(second.briefing).slice(0, 3)).toEqual([
      "topics/25.md",
      "topics/26.md",
      "topics/00.md",
    ]);
  });
});

describe("state", () => {
  it.each([
    { name: "malformed JSON", state: () => "{", error: "not valid JSON" },
    {
      name: "a missing field",
      state: () => ({ lastRun: null, checked: {} }),
      error: "is invalid at",
    },
    {
      name: "an impossible date",
      state: () => ({
        lastRun: "2026-02-31T00:00:00Z",
        checked: {},
        unverified: {},
      }),
      error: "impossible date",
    },
    {
      name: "a future date",
      state: () => ({
        lastRun: null,
        checked: { "topics/bees.md": "2999-01-01T00:00:00Z" },
        unverified: {},
      }),
      error: "must be the review cutoff",
    },
    {
      name: "a path that is no topic",
      state: (cutoff: string) => ({
        lastRun: null,
        checked: { "MEMORY.md": cutoff },
        unverified: {},
      }),
      error: "names MEMORY.md, which is no topic file",
    },
    {
      name: "a file outside the selection",
      state: (cutoff: string) => ({
        lastRun: null,
        checked: { "topics/unknown.md": cutoff },
        unverified: {},
      }),
      error: "topics/unknown.md is not selected for this run",
    },
    {
      name: "an edited inventory",
      state: () => ({
        lastRun: null,
        checked: {},
        unverified: {},
        inventory: { "topics/bees.md": "0" },
      }),
      error: "inventory is maintained automatically",
    },
  ])("rejects $name and keeps the stored version", async ({ state, error }) => {
    const before = JSON.stringify({
      lastRun: null,
      checked: {},
      unverified: {},
    });
    const store = await makeStore({ ...GARDEN, [STATE]: before });
    const { opened, cutoff } = await openDream(store);
    const result = await run(opened, save(state(cutoff)));

    expect(result.isError).toBe(false);
    expect(result.text).toContain(error);
    await expect(get(store, STATE)).resolves.toBe(before);
    await expect(get(opened.env, `${COPY}/${STATE}`)).resolves.toBe(before);
  });

  it("keeps a previous success when a later check cannot verify the file", async () => {
    const checked = { "topics/bees.md": PAST };
    const store = await makeStore({
      ...GARDEN,
      [STATE]: JSON.stringify({ lastRun: PAST, checked, unverified: {} }),
    });
    const { opened, cutoff } = await openDream(store);
    const unverified = { "topics/bees.md": cutoff };
    const lost = await run(
      opened,
      save({ lastRun: cutoff, checked: {}, unverified }),
    );
    expect(lost.text).toContain("keep the previous checked date");
    const kept = await run(
      opened,
      save({ lastRun: cutoff, checked, unverified }),
    );

    expect(kept).toEqual({ isError: false, text: "" });
    await expect(stored(store)).resolves.toMatchObject({ checked, unverified });
  });

  it("leaves stored state it does not understand untouched and says so", async () => {
    const incompatible = '{"version":1,"cycle":null}';
    const store = await makeStore({ ...GARDEN, [STATE]: incompatible });
    const { opened, briefing, cutoff } = await openDream(store);
    expect(briefing).toContain(`${STATE} cannot be used`);
    expect(selection(briefing)).toEqual(Object.keys(GARDEN));
    const result = await run(
      opened,
      save({ lastRun: cutoff, checked: {}, unverified: {} }),
    );

    expect(result.text).toContain("report this instead of replacing it");
    await expect(get(store, STATE)).resolves.toBe(incompatible);
  });

  it("asks for another look at a file someone else changed during the review", async () => {
    const store = await makeStore(GARDEN);
    const { opened, cutoff } = await openDream(store);
    await run(opened, bash(`cat ${COPY}/topics/*.md`));
    await put(store, { "topics/soil.md": "soil, edited\n" });
    const state = {
      lastRun: cutoff,
      checked: { "topics/bees.md": cutoff, "topics/soil.md": cutoff },
      unverified: {},
    };
    const stale = await run(opened, save(state));
    expect(stale.isError).toBe(false);
    expect(stale.text).toContain(
      "topics/soil.md was changed by someone else during this run",
    );
    expect(stale.text).not.toContain("topics/bees.md was changed");
    await expect(get(store, STATE)).resolves.toBeUndefined();

    const reread = await run(opened, bash(`cat ${COPY}/topics/soil.md`));
    expect(reread.text).toBe("soil, edited\n");
    const saved = await run(opened, save(state));
    expect(saved).toEqual({ isError: false, text: "" });
    const { inventory } = await stored(store);
    expect(inventory?.["topics/soil.md"]).toBe(sha("soil, edited\n"));
  });

  it("credits the dreamer's own correction saved in the same command", async () => {
    const store = await makeStore(GARDEN);
    const { opened, cutoff } = await openDream(store);
    const state = JSON.stringify({
      lastRun: cutoff,
      checked: { "topics/roses.md": cutoff },
      unverified: {},
    });
    const result = await run(
      opened,
      bash(
        `cd ${COPY} && echo 'roses bloom in June [almanac]' > topics/roses.md && mkdir .dream && echo '${state}' > ${STATE}`,
      ),
    );

    expect(result).toEqual({ isError: false, text: "" });
    const { inventory } = await stored(store);
    expect(inventory?.["topics/roses.md"]).toBe(
      sha("roses bloom in June [almanac]\n"),
    );
  });
});

describe("removals", () => {
  it("stop at the budget and count only accepted ones", async () => {
    const topics = ["a", "b", "c", "d", "e"].map((name) => `topics/${name}.md`);
    const store = await makeStore(
      Object.fromEntries(topics.map((path) => [path, path])),
    );
    const { opened } = await openDream(store);
    await erase(store, "topics/e.md");
    store.changed("topics/e.md");
    store.failWrites = /a\.md$/;
    const failed = await run(opened, bash(`rm ${COPY}/topics/a.md`));
    expect(failed.text).toContain("disk unavailable");
    store.failWrites = undefined;
    const removed = await run(
      opened,
      bash(`rm ${COPY}/topics/b.md ${COPY}/topics/c.md`),
    );
    expect(removed).toEqual({ isError: false, text: "" });
    await expect(files(store)).resolves.toEqual(["topics/d.md"]);
    const over = await run(opened, bash(`rm ${COPY}/topics/d.md`));

    expect(over.isError).toBe(false);
    expect(over.text).toContain("removal budget");
    await expect(get(store, "topics/d.md")).resolves.toBe("topics/d.md");
    await expect(get(opened.env, `${COPY}/topics/d.md`)).resolves.toBe(
      "topics/d.md",
    );
  });

  it.each(["MEMORY.md", "daily/2026-03-01.md", "preferences/tone.md", STATE])(
    "never include %s",
    async (path) => {
      const store = await makeStore({
        "MEMORY.md": "index",
        "daily/2026-03-01.md": "note",
        "preferences/tone.md": "brief",
        [STATE]: '{"lastRun":null,"checked":{},"unverified":{}}',
      });
      const before = await get(store, path);
      const { opened } = await openDream(store);
      const result = await run(opened, bash(`rm ${COPY}/${path}`));

      expect(result.isError).toBe(false);
      expect(result.text).toContain(`synchronization failed for ${path}`);
      await expect(get(store, path)).resolves.toBe(before);
    },
  );
});

it("maintains a store that a standard agent uses in the same Harness", async () => {
  const store = await makeStore(GARDEN);
  const opened = await openMemory({ store });
  const dreamer = await opened.createConversation(opened.dreaming);
  const copy = copyDirectory(dreamer.id);
  await opened.say("Hello", DONE);
  await opened.sayIn(
    dreamer,
    "Maintain the shared memory.",
    bash(`rm ${copy}/topics/soil.md`),
    DONE,
  );
  await expect
    .poll(() => get(opened.env, `${COPY}/topics/soil.md`))
    .toBeUndefined();
  await opened.say("Remove", bash(`rm ${COPY}/topics/bees.md`), DONE);

  const [refused] = await toolResults(opened);
  expect(refused?.text).toContain("cannot be deleted or renamed away");
  await expect(files(store)).resolves.toEqual([
    "topics/bees.md",
    "topics/roses.md",
  ]);
});
