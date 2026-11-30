import { compile } from "@earendil-works/pi-schema";
import { describe, expect, it } from "vitest";
import { ActivitySummary, parseActivitySummary } from "./summary";

describe("parseActivitySummary", () => {
  it("trims surrounding whitespace", () => {
    const result = parseActivitySummary({ summary: "  Fixed recovery  " });

    expect(result).toEqual({ summary: "Fixed recovery" });
  });

  it("accepts exactly 200 characters", () => {
    const text = "x".repeat(200);

    expect(parseActivitySummary({ summary: text })).toEqual({ summary: text });
  });

  it.each(["", "   ", "x".repeat(201)])(
    "rejects invalid text %j",
    (summary) => {
      expect(() => parseActivitySummary({ summary })).toThrow(TypeError);
    },
  );
});

describe("ActivitySummary schema", () => {
  it("accepts only plain string summaries", () => {
    const check = compile(ActivitySummary).check;

    expect(check({ summary: "Plain text" })).toBe(true);
    expect(check({ summary: { text: "Structured text" } })).toBe(false);
    expect(check({ summary: ["Text"] })).toBe(false);
  });
});
