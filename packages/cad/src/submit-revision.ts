import { defineTool } from "@earendil-works/pi-durable";
import { arr, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import {
  buildModel,
  type CadCommand,
  CadCommandError,
  checkPrinting,
  copyDirectory,
  exportModel,
  inspectModel,
  startServer,
} from "./command";
import { currentJob } from "./conversation";
import { expectOk, joinPath } from "./environment";
import { CAD_SUBMIT_REVISION_TOOL_NAME } from "./names";
import { errorResult } from "./start-job";
import {
  CadDesignsDoc,
  type CadJobStage,
  CadJobsDoc,
  CadRevisionDoc,
} from "./state";

const Parameters = obj({
  script: str({
    pattern: "^(?!.*\\.\\.)[\\w][\\w./-]*\\.py$",
    description: "Main script, relative to your working directory.",
  }),
  model: str({
    pattern: "^[A-Za-z_]\\w*$",
    description: "Name of the @model function that returns the whole design.",
  }),
  summary: str({ minLength: 1, description: "What you made or changed." }),
  assumptions: arr(str(), {
    description:
      "Every value or condition you chose that the user did not give.",
  }),
  assembly: arr(str(), {
    description: "Printing, hardware, and assembly steps, in order.",
  }),
  technology: oneOf(["fdm", "sls", "sla", "mjf"]),
  material: str({ minLength: 1, description: "Such as pla, petg, or nylon." }),
  buildVolume: opt(
    str({
      pattern: "^\\d+x\\d+x\\d+$",
      description: "The user's printer in mm, such as 256x256x256.",
    }),
  ),
  acceptPrintFindingsBecause: opt(
    str({
      minLength: 1,
      description:
        "Only after a refusal for printing errors that are right for this design: why it still prints.",
    }),
  ),
});

export function createSubmitRevisionTool(cad: CadCommand) {
  return defineTool({
    name: CAD_SUBMIT_REVISION_TOOL_NAME,
    description:
      "Submit the finished design. Rebuilds the source from a frozen copy, measures it, checks it for printing, exports STEP, STL, 3MF, and GLB, and ends the job. A failure explains what to fix; submit again after fixing it.",
    parameters: Parameters,
    deferred: true,
    executionMode: "sequential",
    replay: "safe",
    execute: async (args, api, context) => {
      const env = api.env;
      if (env === undefined) {
        return errorResult("cad_submit_revision needs an environment");
      }
      const { key, job, parent } = await currentJob(api, context);
      if (job.kind !== "build") return errorResult("This is not a build job");
      const enter = (stage: CadJobStage) =>
        api.commit(async (tx) => {
          const { jobs } = await tx.doc(CadJobsDoc, parent);
          const running = jobs[key];
          if (running !== undefined) running.stage = stage;
        }, context);
      const join = (...parts: string[]) =>
        joinPath(env, [job.directory, ...parts], context);
      const work = await join("work");
      const directory = await join("revision");
      const source = {
        directory: await join("revision", "source"),
        script: args.script,
        model: args.model,
      };
      const print = {
        technology: args.technology,
        material: args.material,
        buildVolume: args.buildVolume ?? null,
      };
      try {
        await enter("building");
        await expectOk(env.createDir(directory, { recursive: true }, context));
        await copyDirectory(env, work, source.directory, context);
        await startServer(env, cad, context);
        const id = await buildModel(env, cad, source, context);
        await enter("checking");
        const inspection = await inspectModel(env, cad, id, directory, context);
        const check = await checkPrinting(
          env,
          cad,
          id,
          print,
          directory,
          context,
        );
        const accepted = args.acceptPrintFindingsBecause ?? null;
        if (check.status !== "passed" && accepted === null) {
          await enter("working");
          return errorResult(
            [
              `Refused: ${check.summary}`,
              ...check.findings.map(
                ({ severity, message, location, hint }) =>
                  `[${severity}] ${location ?? ""} ${message}. ${hint ?? ""}`,
              ),
            ].join("\n"),
          );
        }
        await enter("exporting");
        const files = await exportModel(env, cad, id, directory, context);
        const createdAt = new Date(api.now()).toISOString();
        const { parts, bounds, volume, parameters } = inspection.summary;
        const number = await api.commit(async (tx) => {
          const { jobs } = await tx.doc(CadJobsDoc, parent);
          const running = jobs[key];
          if (running?.status !== "running") return undefined;
          const { designs } = await tx.doc(CadDesignsDoc, parent);
          const design = designs[job.design] ?? {
            title: job.title,
            revisions: [],
          };
          const next = (design.revisions.at(-1)?.number ?? 0) + 1;
          await tx.doc(CadRevisionDoc, parent, key, {
            design: job.design,
            title: job.title,
            number: next,
            createdAt,
            conversationId: api.conversationId,
            environment: env.id,
            directory,
            source: { ...source, digest: inspection.closure.key },
            files,
            measurements: {
              boundsMm: {
                min: bounds.min,
                max: bounds.max,
                size: bounds.size,
              },
              volumeMm3: volume,
              parts: parts.occurrences,
            },
            parameters: parameters.map(
              ({ name, value, unit, min, max, source }) => ({
                name,
                value,
                unit,
                min,
                max,
                source,
              }),
            ),
            print,
            printCheck: { ...check, acceptedBecause: accepted },
            brief: job.brief,
            summary: args.summary,
            assumptions: args.assumptions,
            assembly: args.assembly,
            reviews: [],
          });
          design.title = job.title;
          design.revisions.push({
            key,
            number: next,
            createdAt,
            directory,
            snapshot: files.snapshot,
            verdict: null,
          });
          designs[job.design] = design;
          running.revisionKey = key;
          running.status = "completed";
          running.endedAt = createdAt;
          return next;
        }, context);
        return {
          output: [
            {
              type: "text",
              text:
                number === undefined
                  ? "This job has already ended"
                  : `Submitted revision ${number}`,
            },
          ],
          details: { job: key, design: job.design },
          control: { terminate: true },
        };
      } catch (error) {
        if (!(error instanceof CadCommandError)) throw error;
        await enter("working");
        return errorResult(error.message);
      }
    },
  });
}
