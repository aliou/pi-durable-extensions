import { expect } from "vitest";
import type { ActivitySummaryState } from "../src/index";
import { state } from "./activity";
import type { Opened } from "./harness";

declare module "vitest" {
  interface Matchers<
    R extends void | Promise<void> = void | Promise<void>,
    T = unknown,
  > {
    toHaveActivity(expected: ActivitySummaryState["latest"]): R;
  }
}

expect.extend({
  async toHaveActivity(
    received: Opened,
    expected: ActivitySummaryState["latest"],
  ) {
    let latest: ActivitySummaryState["latest"];
    let matches = false;
    await expect
      .poll(async () => {
        const current = await state(received);
        latest = current?.latest ?? null;
        matches = this.equals(latest, expected);
        return matches;
      })
      .toBe(true);
    return {
      pass: matches,
      message: () =>
        `expected activity ${this.utils.printReceived(latest)} to equal ${this.utils.printExpected(expected)}`,
    };
  },
});
