import type { Context } from "@earendil-works/chord/context";
import { defineTool, type ToolExecutionApi } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { arr, obj, oneOf, str } from "@earendil-works/pi-schema";
import { type CadCommand, execute, startServer, tail } from "./command";
import { currentJob } from "./conversation";
import { expectOk, joinPath } from "./environment";
import { CAD_EXAMINE_TOOL_NAME, CAD_READ_TOOL_NAME } from "./names";
import { errorResult } from "./start-job";
import { CadRevisionDoc } from "./state";

const WRITING_OPTIONS = ["--out", "--job", "--deck"];

function isWritingOption(option: string): boolean {
  const [flag = ""] = option.split("=");
  return (
    flag.length > 2 &&
    WRITING_OPTIONS.some(
      (name) => flag.startsWith(name) || name.startsWith(flag),
    )
  );
}

async function reviewedRevision(api: ToolExecutionApi, context: Context) {
  const { job, parent } = await currentJob(api, context);
  if (job.kind !== "review" || job.revisionKey === null) {
    throw new Error("This tool works only in a CAD review");
  }
  const revision = await api.snapshot(
    CadRevisionDoc,
    parent,
    job.revisionKey,
    context,
  );
  if (revision === undefined) throw new Error("The revision is gone");
  return { job, revision };
}

async function image(env: ExecutionEnv, path: string, context: Context) {
  const bytes = await expectOk(env.readBinaryFile(path, context));
  return {
    type: "image" as const,
    data: Buffer.from(bytes).toString("base64"),
    mimeType: "image/png",
  };
}

export function createExamineTool(cad: CadCommand) {
  return defineTool({
    name: CAD_EXAMINE_TOOL_NAME,
    description: `Examine the revision's exact geometry. Units are mm, N, and MPa.
- inspect: parts, bounds, volume. Options: a part or face ref for one element.
- snapshot: a picture. Options: --camera iso|front|back|left|right|top|bottom|AZ:EL, --display MODE or a cutaway such as {"clip":{"enabled":true,"axis":"x","at":0}}.
- dfm: a printing check. Options: --process printing --technology fdm --material pla.
- interference: parts that share volume.
- solve: linear static stress. Without options it lists the faces. With --study and a JSON object it solves: {"material":{"name":"PLA","E_MPa":3500,"nu":0.36,"yield_MPa":50},"fixtures":[{"faces":["REF"],"type":"fixed"}],"loads":[{"faces":["REF"],"type":"force","vector_N":[0,0,-50]}]}.
Pass {"options":["--help"]} for every option of an operation.`,
    parameters: obj({
      operation: oneOf(["inspect", "snapshot", "dfm", "interference", "solve"]),
      options: arr(str(), {
        description: "Command-line options, one string per argument.",
      }),
    }),
    deferred: true,
    executionMode: "sequential",
    replay: "safe",
    execute: async (args, api, context) => {
      const env = api.env;
      if (env === undefined) {
        return errorResult("cad_examine needs an environment");
      }
      const refused = args.options.find(isWritingOption);
      if (refused !== undefined) {
        return errorResult(`${refused} is not available in a review`);
      }
      const { job, revision } = await reviewedRevision(api, context);
      const output = await joinPath(
        env,
        [job.directory, "review", api.callId],
        context,
      );
      const picture = `${output}.png`;
      const command = [
        ...cad,
        "step",
        args.operation,
        revision.files.step.path,
      ];
      if (args.operation === "snapshot") command.push(picture);
      if (args.options.includes("--study")) {
        command.push("--out", output, "--json");
      }
      await startServer(env, cad, context);
      const result = await execute(
        env,
        [...command, ...args.options],
        job.directory,
        context,
      );
      const text = tail(result.stdout + result.stderr);
      if (args.operation !== "snapshot" || result.exitCode !== 0) {
        return {
          output: [
            { type: "text", text: `${text}\nexit status ${result.exitCode}` },
          ],
        };
      }
      return { output: [await image(env, picture, context)] };
    },
  });
}

export const ReadRevisionFileTool = defineTool({
  name: CAD_READ_TOOL_NAME,
  description:
    "Read a text file of the revision, such as source/dock.py. Lists the directory when the path is one.",
  parameters: obj({
    path: str({
      pattern: "^(?!.*\\.\\.)[\\w][\\w./-]*$",
      description: "Path relative to the revision, such as source.",
    }),
  }),
  deferred: true,
  replay: "safe",
  execute: async (args, api, context) => {
    const env = api.env;
    if (env === undefined) return errorResult("cad_read needs an environment");
    const { revision } = await reviewedRevision(api, context);
    const requested = await joinPath(
      env,
      [revision.directory, args.path],
      context,
    );
    const resolved = await env.canonicalPath(requested, context);
    if (!resolved.ok) return errorResult(resolved.error.message);
    const path = resolved.value;
    const root = await expectOk(env.canonicalPath(revision.directory, context));
    if (!path.startsWith(`${root}/`)) {
      return errorResult(`${args.path} is outside the revision`);
    }
    const info = await env.fileInfo(path, context);
    if (!info.ok) return errorResult(info.error.message);
    if (info.value.kind === "directory") {
      const entries = await expectOk(env.listDir(path, context));
      return {
        output: [
          { type: "text", text: entries.map((entry) => entry.name).join("\n") },
        ],
      };
    }
    const text = await env.readTextFile(path, context);
    if (!text.ok) return errorResult(text.error.message);
    return { output: [{ type: "text", text: text.value }] };
  },
});
