import { readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Actor,
  type Actors,
  call,
  context,
  documents,
  offeredTools,
  open,
  plate,
  type Request,
  RestartableMemoryStorage,
  reports,
  revision,
  SUBMISSION,
  say,
  submit,
  waitForReports,
  workDirectory,
} from "../tests/harness";
import { CadDesignsDoc, CadJobsDoc, CadRevisionDoc } from "./index";

const TIMEOUT = process.env.CAD_COMMAND === undefined ? 20_000 : 300_000;

const main: Actor = ({ messages }) => {
  const last = messages.at(-1) ?? "";
  if (last.startsWith("BUILD")) {
    return call("cad_build", { design: "plate", title: "Plate", brief: last });
  }
  if (last.startsWith("REVIEW")) return call("cad_review", { design: "plate" });
  return say("MAIN-ANSWER noted");
};

function builderWriting(...scripts: string[]): Actor {
  let step = 0;
  return (request) => {
    const script = scripts[Math.floor(step / 2)];
    const submitting = step % 2 === 1;
    step += 1;
    if (script === undefined) return say("Nothing left to do");
    return submitting
      ? call("cad_submit_revision", SUBMISSION)
      : call("write", {
          path: join(workDirectory(request), "plate.py"),
          content: script,
        });
  };
}

const reviewer: Actor = ({ messages }) =>
  messages.length === 1
    ? call("cad_examine", {
        operation: "snapshot",
        options: ["--camera", "front"],
      })
    : call("cad_submit_review", {
        findings: [
          {
            severity: "high",
            hazard: "It tips over",
            evidence: "30 mm tall on a 6 mm base",
            recommendation: "Widen the base",
          },
        ],
        notChecked: ["Real print strength"],
      });

async function buildOnce(actors: Partial<Actors> = {}) {
  const current = await open({
    main,
    builder: builderWriting(plate({ thickness: 6 })),
    reviewer,
    ...actors,
  });
  await submit(current, "I like cats");
  await submit(current, "BUILD a 6 mm plate");
  await waitForReports(current, 1);
  return current;
}

function lastToolResult(requests: Request[]) {
  return requests.at(-1)?.messages.at(-1) ?? "";
}

describe("cad_build", () => {
  it(
    "turns a job into a revision with files, measurements, and a report",
    async () => {
      const current = await buildOnce();
      const { designs, jobs } = await documents(current);
      const listed = designs.plate?.revisions ?? [];
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ number: 1, verdict: null });
      const stored = await revision(current, listed[0]?.key ?? "");
      expect(stored).toMatchObject({
        design: "plate",
        brief: "BUILD a 6 mm plate",
        printCheck: { status: "passed", acceptedBecause: null },
        parameters: [{ name: "thickness", value: 6, unit: "mm" }],
      });
      expect(stored.measurements.boundsMm.size[0]).toBeCloseTo(30);
      for (const file of Object.values(stored.files)) {
        const bytes = await readFile(file.path);
        expect(bytes.length).toBe(file.size);
        expect(file.path.startsWith(current.cwd)).toBe(true);
      }
      expect(jobs).toMatchObject([
        { kind: "build", status: "completed", revisionKey: listed[0]?.key },
      ]);
      const [report] = await reports(current);
      expect(report).toContain('Revision 1 of "Plate"');
    },
    TIMEOUT,
  );

  it(
    "gives the builder the conversation but not the orchestrator's tools",
    async () => {
      const current = await buildOnce();
      const first = current.requests.builder[0];
      expect(first?.messages.slice(0, 3)).toEqual([
        "I like cats",
        "MAIN-ANSWER noted",
        "BUILD a 6 mm plate",
      ]);
      const { jobs } = await documents(current);
      const builder = await offeredTools(
        current,
        jobs[0]?.conversationId ?? current.root.id,
      );
      expect(builder).toEqual([
        "bash",
        "cad_submit_revision",
        "edit",
        "read",
        "write",
      ]);
      const orchestrator = await offeredTools(current, current.root.id);
      expect(orchestrator).toEqual([
        "bash",
        "cad_build",
        "cad_review",
        "edit",
        "read",
        "write",
      ]);
    },
    TIMEOUT,
  );

  it(
    "sends build and printing failures back until the design passes",
    async () => {
      const current = await buildOnce({
        builder: builderWriting(
          plate({ thickness: 6, broken: true }),
          plate({ thickness: 0.3 }),
          plate({ thickness: 6 }),
        ),
      });
      const results = current.requests.builder.map(
        ({ messages }) => messages.at(-1) ?? "",
      );
      expect(results[2]).toContain("undefined_name");
      expect(results[4]).toContain("Refused: FAILED");
      const { designs } = await documents(current);
      expect(designs.plate?.revisions).toHaveLength(1);
    },
    TIMEOUT,
  );

  it(
    "starts the next revision from the latest source and keeps the earlier one",
    async () => {
      const seen: string[] = [];
      const write = builderWriting(
        plate({ thickness: 6 }),
        plate({ thickness: 9 }),
      );
      const current = await buildOnce({
        builder: async (request, signal) => {
          if (request.messages.at(-1)?.startsWith("You are the CAD agent")) {
            const existing = await readFile(
              join(workDirectory(request), "plate.py"),
              "utf8",
            ).catch(() => "empty");
            seen.push(existing);
          }
          return write(request, signal);
        },
      });
      await submit(current, "BUILD it thicker");
      await waitForReports(current, 2);
      expect(seen).toEqual(["empty", plate({ thickness: 6 })]);
      const { designs } = await documents(current);
      const revisions = designs.plate?.revisions ?? [];
      expect(revisions.map(({ number }) => number)).toEqual([1, 2]);
      const [first, second] = await Promise.all(
        revisions.map(({ key }) => revision(current, key)),
      );
      expect(first?.parameters[0]?.value).toBe(6);
      expect(second?.parameters[0]?.value).toBe(9);
      const kept = await readFile(
        join(first?.source.directory ?? "", "plate.py"),
        "utf8",
      );
      expect(kept).toBe(plate({ thickness: 6 }));
    },
    TIMEOUT,
  );

  it(
    "reports the builder's question when it ends without a revision",
    async () => {
      const current = await buildOnce({
        builder: () => say("How wide is the fob?"),
      });
      const { designs, jobs } = await documents(current);
      expect(designs).toEqual({});
      expect(jobs).toMatchObject([
        { status: "failed", message: "How wide is the fob?" },
      ]);
      const [report] = await reports(current);
      expect(report).toContain("How wide is the fob?");
    },
    TIMEOUT,
  );

  it(
    "settles and reports a job that cannot start",
    async () => {
      const current = await open({ main });
      await writeFile(join(current.cwd, ".cad"), "not a directory");
      await submit(current, "BUILD a 6 mm plate");
      await waitForReports(current, 1);
      const { jobs } = await documents(current);
      expect(jobs).toMatchObject([{ status: "failed" }]);
      expect(jobs[0]?.endedAt).not.toBeNull();
      const [report] = await reports(current);
      expect(report).toContain("could not start");
    },
    TIMEOUT,
  );

  it(
    "finishes a job interrupted by a restart once",
    async () => {
      const storage = new RestartableMemoryStorage();
      const held = Promise.withResolvers<void>();
      const before = await open(
        {
          main,
          builder: async (_request, signal) => {
            held.resolve();
            await new Promise((resolve) =>
              signal?.addEventListener("abort", resolve, { once: true }),
            );
            return say("interrupted");
          },
        },
        { storage },
      );
      await submit(before, "BUILD a 6 mm plate");
      await held.promise;
      await submit(before, "Still there?");
      await before.harness.close(context);
      const after = await open(
        { main, builder: builderWriting(plate({ thickness: 6 })) },
        { storage },
      );
      after.harness.resume();
      await waitForReports(after, 1);
      const { designs, jobs } = await documents(after);
      expect(designs.plate?.revisions).toHaveLength(1);
      expect(jobs).toMatchObject([{ status: "completed" }]);
    },
    TIMEOUT,
  );
});

describe("stopping", () => {
  it(
    "keeps a job through a normal abort and stops it with a background abort",
    async () => {
      const held = Promise.withResolvers<void>();
      const current = await open({
        main,
        builder: async (_request, signal) => {
          held.resolve();
          await new Promise((resolve) =>
            signal?.addEventListener("abort", resolve, { once: true }),
          );
          return say("stopped");
        },
      });
      await submit(current, "BUILD a 6 mm plate");
      await held.promise;
      await current.root.abort(context);
      const kept = await documents(current);
      expect(kept.jobs).toMatchObject([{ status: "running" }]);
      await current.root.abort(context, { background: true });
      const stopped = await documents(current);
      expect(stopped.jobs).toMatchObject([{ status: "stopped" }]);
      const found = await reports(current);
      expect(found).toEqual([]);
    },
    TIMEOUT,
  );
});

describe("cad_review", () => {
  it(
    "reviews the frozen revision without the conversation's reasoning",
    async () => {
      const current = await buildOnce();
      await submit(current, "REVIEW it");
      await waitForReports(current, 2);
      const first = current.requests.reviewer[0];
      expect(first?.messages).toHaveLength(1);
      expect(first?.messages[0]).toContain("I like cats");
      expect(first?.messages[0]).toContain("BUILD a 6 mm plate");
      expect(first?.messages[0]).not.toMatch(/SECRET|MAIN-ANSWER|\[cad\]/);
      const { designs, jobs } = await documents(current);
      const tools = await offeredTools(
        current,
        jobs[1]?.conversationId ?? current.root.id,
      );
      expect(tools).toEqual(["cad_examine", "cad_read", "cad_submit_review"]);
      const [listed] = designs.plate?.revisions ?? [];
      expect(listed?.verdict).toBe("blocking");
      const stored = await revision(current, listed?.key ?? "");
      expect(stored.reviews).toMatchObject([
        { verdict: "blocking", notChecked: ["Real print strength"] },
      ]);
      const found = await reports(current);
      expect(found[1]).toContain("It tips over");
    },
    TIMEOUT,
  );

  it(
    "keeps the reviewer inside the frozen revision",
    async () => {
      const attempts = [
        call("cad_read", { path: "source/plate.py" }),
        call("cad_read", { path: "source/notes.txt" }),
        call("cad_examine", { operation: "solve", options: ["--ou", "/tmp"] }),
        call("cad_submit_review", { findings: [], notChecked: [] }),
      ];
      const current = await buildOnce({
        reviewer: () => attempts.shift() ?? say("done"),
      });
      const { designs } = await documents(current);
      const [listed] = designs.plate?.revisions ?? [];
      const notes = join(current.cwd, "notes.txt");
      await writeFile(notes, "private reasoning");
      await symlink(
        notes,
        join(listed?.directory ?? "", "source", "notes.txt"),
      );
      await submit(current, "REVIEW it");
      await waitForReports(current, 2);
      const results = current.requests.reviewer.map(
        ({ messages }) => messages.at(-1) ?? "",
      );
      expect(results[1]).toContain("def plate()");
      expect(results[2]).toContain("outside the revision");
      expect(results[2]).not.toContain("private reasoning");
      expect(results[3]).toContain("not available in a review");
    },
    TIMEOUT,
  );

  it(
    "refuses a design without a revision",
    async () => {
      const current = await open({ main });
      await submit(current, "REVIEW it");
      expect(lastToolResult(current.requests.main)).toContain(
        "has no revision to review",
      );
    },
    TIMEOUT,
  );
});

describe("documents", () => {
  it(
    "carries designs and revisions into a fork",
    async () => {
      const current = await buildOnce();
      const page = await current.root.entries({}, 1, undefined, context);
      const at = page.items[0]?.id;
      if (at === undefined) throw new Error("No entry to fork at");
      const fork = await current.root.fork(
        at,
        { ownership: { kind: "ownerless" } },
        context,
      );
      const designs = await current.harness.snapshot(
        CadDesignsDoc,
        fork.id,
        context,
      );
      const key = designs?.designs.plate?.revisions[0]?.key ?? "";
      const stored = await current.harness.snapshot(
        CadRevisionDoc,
        fork.id,
        key,
        context,
      );
      expect(stored?.number).toBe(1);
    },
    TIMEOUT,
  );

  it(
    "streams a job's progress to a document watch",
    async () => {
      const current = await buildOnce({
        builder: builderWriting(
          plate({ thickness: 6 }),
          plate({ thickness: 9 }),
        ),
      });
      const watch = await current.harness.watchDoc(
        CadJobsDoc,
        current.root.id,
        context,
      );
      const stages: string[] = [];
      watch?.start(async (update) => {
        if (update.kind !== "value") return;
        const job = Object.values(update.value.jobs)[1];
        const stage = job === undefined ? "" : `${job.status} ${job.stage}`;
        if (stage !== "" && stages.at(-1) !== stage) stages.push(stage);
      });
      await submit(current, "BUILD again");
      await waitForReports(current, 2);
      expect(stages.at(0)).toBe("running working");
      expect(stages).toContain("running building");
    },
    TIMEOUT,
  );
});
