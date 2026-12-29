import { contentText } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  defineTask,
  SubmissionSettled,
  type TaskId,
} from "@earendil-works/pi-durable";
import { copyDirectory } from "./command";
import { expectOk } from "./environment";
import {
  CAD_BRIEF_KIND,
  CAD_JOB_TASK_NAME,
  CAD_PREPARE_TASK_NAME,
  CAD_REPORT_KIND,
} from "./names";
import { reviewReport, revisionReport } from "./prompt";
import { type CadJob, CadJobsDoc, CadRevisionDoc } from "./state";

const SETTLED = "settled";

export type CadJobInput = {
  key: string;
  message: string;
  directory: string;
  sourceDirectory: string;
  baseSource: string | null;
};

type CadJobState =
  | { phase: "start" }
  | { phase: "prepared"; prepareTaskId: TaskId<null> }
  | { phase: "collect" }
  | { phase: "report"; report: string };

export const CadPrepareTask = defineTask<
  CadJobInput & { jobTaskId: TaskId<null> },
  { phase: "prepare" },
  null
>({
  name: CAD_PREPARE_TASK_NAME,
  version: 1,
  initial: () => ({ phase: "prepare" }),
  phases: {
    prepare: async (task, runtime, context) => {
      const { key, message, directory, sourceDirectory, baseSource } =
        task.input;
      const env = await runtime.env(context);
      if (env === undefined) throw new Error("A CAD job needs an environment");
      const prepared = await expectOk(env.exists(sourceDirectory, context));
      if (!prepared) {
        await expectOk(env.createDir(directory, { recursive: true }, context));
        if (baseSource === null) {
          await expectOk(
            env.createDir(sourceDirectory, { recursive: true }, context),
          );
        } else {
          await copyDirectory(env, baseSource, sourceDirectory, context);
        }
      }
      const state = await runtime.snapshot(
        CadJobsDoc,
        runtime.conversationId,
        context,
      );
      const job = state?.jobs[key];
      if (job === undefined) throw new Error("The CAD job is gone");
      const child = await runtime.conversation(job.conversationId, context);
      if (child === undefined) throw new Error("The CAD agent is gone");
      await child.submit(
        {
          type: "input",
          content: message,
          requestId: `cad-job:${key}`,
          entry: { kind: CAD_BRIEF_KIND, data: { job: key } },
          notify: { taskId: task.input.jobTaskId, key: SETTLED },
        },
        context,
      );
      await runtime.commit(
        () => ({
          status: "terminal",
          outcome: { status: "completed", result: null },
        }),
        context,
      );
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({ status: "terminal", outcome: { status: "aborted" } }),
      context,
    );
  },
});

export const CadJobTask = defineTask<CadJobInput, CadJobState, null>({
  name: CAD_JOB_TASK_NAME,
  version: 1,
  initial: () => ({ phase: "start" }),
  phases: {
    start: async (task, runtime, context) => {
      await runtime.commit(async (tx) => {
        const prepareTaskId = await tx.createTask(
          CadPrepareTask,
          { ...task.input, jobTaskId: runtime.taskId },
          { ownership: { kind: "task", taskId: runtime.taskId } },
        );
        return {
          status: "waiting",
          checkpoint: { phase: "prepared", prepareTaskId },
          on: [prepareTaskId],
          policy: "allSettled",
        };
      }, context);
    },
    prepared: async (task, runtime, context) => {
      const [outcome] = await runtime.outcomes(
        [task.state.checkpoint.prepareTaskId],
        context,
      );
      if (outcome?.status === "completed") {
        await runtime.commit(
          () => ({
            status: "sleeping",
            checkpoint: { phase: "collect" },
            signals: [SubmissionSettled.key(SETTLED)],
          }),
          context,
        );
        return;
      }
      await runtime.commit(async (tx) => {
        const { jobs } = await tx.doc(CadJobsDoc, runtime.conversationId);
        const job = jobs[task.input.key];
        if (job === undefined) throw new Error("The CAD job is gone");
        job.status = "failed";
        job.endedAt = new Date().toISOString();
        job.message = `The job could not start: ${outcome?.error?.message ?? "stopped"}`;
        return {
          status: "running",
          checkpoint: { phase: "report", report: failureReport(job) },
        };
      }, context);
    },
    collect: async (task, runtime, context) => {
      const signal = await runtime.readSignal(
        SubmissionSettled,
        SETTLED,
        context,
      );
      if (signal?.kind !== "value") throw new Error("The CAD agent is gone");
      const settled = signal.value;
      const state = await runtime.snapshot(
        CadJobsDoc,
        runtime.conversationId,
        context,
      );
      const revisionKey = state?.jobs[task.input.key]?.revisionKey ?? null;
      const revision =
        revisionKey === null
          ? undefined
          : await runtime.snapshot(
              CadRevisionDoc,
              runtime.conversationId,
              revisionKey,
              context,
            );
      await runtime.commit(async (tx) => {
        const { jobs } = await tx.doc(CadJobsDoc, runtime.conversationId);
        const job = jobs[task.input.key];
        if (job === undefined) throw new Error("The CAD job is gone");
        if (job.status === "running") {
          job.status = "failed";
          job.endedAt = new Date().toISOString();
          if (settled.status === "done" && settled.type === "input") {
            const answer = await tx.entry(AssistantEntry, settled.answer);
            job.message = answerText(answer);
          } else {
            job.message = `The agent stopped: ${settled.status === "unanswered" ? settled.reason : settled.status}`;
          }
        }
        const report =
          job.status === "completed" && revision !== undefined
            ? job.kind === "build"
              ? revisionReport(revision)
              : reviewReport(revision, task.input.key)
            : failureReport(job);
        return { status: "running", checkpoint: { phase: "report", report } };
      }, context);
    },
    report: async (task, runtime, context) => {
      const parent = await runtime.conversation(
        runtime.conversationId,
        context,
      );
      if (parent === undefined) throw new Error("The conversation is gone");
      await parent.submit(
        {
          type: "input",
          content: task.state.checkpoint.report,
          whenBusy: "followUp",
          requestId: `cad-report:${task.input.key}`,
          entry: { kind: CAD_REPORT_KIND, data: { job: task.input.key } },
        },
        context,
      );
      await runtime.commit(
        () => ({
          status: "terminal",
          outcome: { status: "completed", result: null },
        }),
        context,
      );
    },
  },
  abort: async (task, runtime, context) => {
    await runtime.commit(async (tx) => {
      const { jobs } = await tx.doc(CadJobsDoc, runtime.conversationId);
      const job = jobs[task.input.key];
      if (job?.status === "running") {
        job.status = "stopped";
        job.endedAt = new Date().toISOString();
      }
      return { status: "terminal", outcome: { status: "aborted" } };
    }, context);
  },
});

function answerText(
  entry: { model?: readonly { role: string; content?: unknown }[] } | undefined,
): string {
  const message = entry?.model?.[0];
  return message === undefined
    ? "The agent ended without an answer"
    : contentText(message.content as Parameters<typeof contentText>[0]);
}

function failureReport(job: Readonly<CadJob>): string {
  return `[cad] The ${job.kind} job for "${job.title}" (design ${job.design}) ended without a result.

${job.message ?? ""}`;
}
