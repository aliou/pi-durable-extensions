import { compile, obj, str } from "@earendil-works/pi-schema";

export const RunReportSummary = obj({
  summary: str({ minLength: 1, maxLength: 200, pattern: "\\S" }),
});

const isRunReportSummary = compile(RunReportSummary).check;

export function parseRunReportSummary(value: { summary: string }) {
  const summary = { summary: value.summary.trim() };
  if (!isRunReportSummary(summary)) {
    throw new TypeError(
      "A run report summary requires non-whitespace text of at most 200 characters",
    );
  }
  return summary;
}
