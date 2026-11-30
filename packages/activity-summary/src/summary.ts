import { compile, obj, str } from "@earendil-works/pi-schema";

export const ActivitySummary = obj({
  summary: str({ minLength: 1, maxLength: 200, pattern: "\\S" }),
});

const isActivitySummary = compile(ActivitySummary).check;

export function parseActivitySummary(value: { summary: string }) {
  const summary = { summary: value.summary.trim() };
  if (!isActivitySummary(summary)) {
    throw new TypeError(
      "An activity summary requires non-whitespace text of at most 200 characters",
    );
  }
  return summary;
}
