import { describe, expect, it } from "vitest";
import { removalLimit, selectTopics } from "./selection";
import type { DreamState } from "./state";

const OLD = "2026-01-01T00:00:00.000Z";
const RECENT = "2026-02-01T00:00:00.000Z";

function stateWith(changes: Partial<DreamState>): DreamState {
  return { lastRun: null, checked: {}, unverified: {}, ...changes };
}

describe("selectTopics", () => {
  it("takes changed files, then never checked ones, then the oldest checks, with ties by path", () => {
    const topics = {
      "topics/recent.md": "1",
      "topics/old-b.md": "1",
      "topics/old-a.md": "1",
      "topics/attempted.md": "1",
      "topics/never.md": "1",
      "topics/new.md": "1",
      "topics/changed.md": "2",
    };
    const { "topics/new.md": _new, ...known } = topics;
    const state = stateWith({
      inventory: { ...known, "topics/changed.md": "1" },
      checked: {
        "topics/recent.md": RECENT,
        "topics/old-b.md": OLD,
        "topics/old-a.md": OLD,
        "topics/changed.md": RECENT,
      },
      unverified: { "topics/attempted.md": RECENT },
    });

    expect(selectTopics(topics, state)).toEqual([
      "topics/changed.md",
      "topics/new.md",
      "topics/never.md",
      "topics/old-a.md",
      "topics/old-b.md",
      "topics/attempted.md",
      "topics/recent.md",
    ]);
  });

  it("moves on from files whose latest attempt could not verify them", () => {
    const paths = Array.from(
      { length: 26 },
      (_, index) => `topics/${String(index).padStart(2, "0")}.md`,
    );
    const topics = Object.fromEntries(paths.map((path) => [path, "1"]));
    const attempted = paths.slice(0, 25);
    const state = stateWith({
      inventory: topics,
      checked: {
        ...Object.fromEntries(attempted.map((path) => [path, OLD])),
        "topics/25.md": "2026-01-15T00:00:00.000Z",
      },
      unverified: Object.fromEntries(attempted.map((path) => [path, RECENT])),
    });

    expect(selectTopics(topics, state)[0]).toBe("topics/25.md");
  });

  it("selects at most 25 files", () => {
    const paths = Array.from(
      { length: 30 },
      (_, index) => `topics/${String(index).padStart(2, "0")}.md`,
    );
    const topics = Object.fromEntries(paths.map((path) => [path, "1"]));

    expect(selectTopics(topics, stateWith({}))).toEqual(paths.slice(0, 25));
  });
});

it.each([
  { topics: 0, cap: 3 },
  { topics: 26, cap: 3 },
  { topics: 27, cap: 4 },
  { topics: 100, cap: 15 },
])("allows $cap removals for $topics topics", ({ topics, cap }) => {
  expect(removalLimit(topics)).toBe(cap);
});
