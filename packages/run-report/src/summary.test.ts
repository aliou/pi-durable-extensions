import { compile } from "@earendil-works/pi-schema";
import { describe, expect, it } from "vitest";
import { parseRunReportSummary, RunReportSummary } from "./summary";

describe("parseRunReportSummary", () => {
  it("trims surrounding whitespace", () => {
    const result = parseRunReportSummary({ summary: "  Fixed recovery  " });

    expect(result).toEqual({ summary: "Fixed recovery" });
  });

  it("accepts exactly 200 characters", () => {
    const text = "x".repeat(200);

    expect(parseRunReportSummary({ summary: text })).toEqual({ summary: text });
  });

  it.each(["", "   ", "x".repeat(201)])(
    "rejects invalid text %j",
    (summary) => {
      expect(() => parseRunReportSummary({ summary })).toThrow(TypeError);
    },
  );
});

describe("RunReportSummary schema", () => {
  it("accepts only plain string summaries", () => {
    const check = compile(RunReportSummary).check;

    expect(check({ summary: "Plain text" })).toBe(true);
    expect(check({ summary: { text: "Structured text" } })).toBe(false);
    expect(check({ summary: ["Text"] })).toBe(false);
  });
});
