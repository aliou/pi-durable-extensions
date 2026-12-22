import type { Context } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import {
  arr,
  bool,
  compile,
  int,
  nul,
  num,
  obj,
  opt,
  type Schema,
  str,
  union,
} from "@earendil-works/pi-schema";
import { expectOk, joinPath } from "./environment";
import { CadBounds, type CadFile, type CadPrintCheck } from "./state";

export type CadCommand = readonly string[];

const COMMAND_TIMEOUT_SECONDS = 900;
const OUTPUT_TAIL = 6_000;
const BUILT_MODEL =
  /^\S+ .+::(?<model>\w+) .*\n(?: {2}(?!id: ).*\n)* {2}id: (?<id>[0-9a-f-]{36})$/gm;

const Inspection = obj(
  {
    summary: obj(
      {
        parts: obj({ occurrences: int() }, { open: true }),
        bounds: CadBounds,
        volume: num(),
        parameters: arr(
          obj(
            {
              name: str(),
              value: union([str(), num(), bool()]),
              unit: union([str(), nul()]),
              min: union([num(), nul()]),
              max: union([num(), nul()]),
              source: str(),
            },
            { open: true },
          ),
        ),
      },
      { open: true },
    ),
    closure: obj({ key: str() }, { open: true }),
  },
  { open: true },
);

const PrintCheck = obj(
  {
    summary: str(),
    findings: arr(
      obj(
        {
          severity: str(),
          code: str(),
          message: str(),
          location: opt(union([str(), nul()])),
          hint: opt(union([str(), nul()])),
        },
        { open: true },
      ),
    ),
  },
  { open: true },
);

export class CadCommandError extends Error {}

export async function execute(
  env: ExecutionEnv,
  command: readonly string[],
  cwd: string,
  context: Context,
) {
  let stdout = "";
  let stderr = "";
  const result = await expectOk(
    env.exec(
      command,
      {
        cwd,
        timeout: COMMAND_TIMEOUT_SECONDS,
        onOutput: (text, _context, info) => {
          if (info.stream === "stdout") stdout += text;
          else stderr += text;
        },
      },
      context,
    ),
  );
  return { exitCode: result.exitCode, stdout, stderr };
}

async function expectSuccess(
  env: ExecutionEnv,
  command: readonly string[],
  cwd: string,
  context: Context,
) {
  const result = await execute(env, command, cwd, context);
  if (result.exitCode !== 0) {
    throw new CadCommandError(
      `${command.join(" ")} exited with ${result.exitCode}\n${tail(result.stdout + result.stderr)}`,
    );
  }
  return result.stdout;
}

export function tail(text: string): string {
  return text.length > OUTPUT_TAIL ? text.slice(-OUTPUT_TAIL) : text;
}

function parseJson<T>(schema: Schema<T>, text: string, what: string): T {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new CadCommandError(`${what} returned no JSON\n${tail(text)}`);
  }
  const validator = compile(schema);
  if (!validator.check(value)) {
    throw new CadCommandError(`${what} returned an unexpected shape`);
  }
  return value;
}

export async function copyDirectory(
  env: ExecutionEnv,
  from: string,
  to: string,
  context: Context,
) {
  await expectOk(env.remove(to, { recursive: true, force: true }, context));
  await expectSuccess(env, ["cp", "-R", from, to], env.cwd, context);
}

export async function startServer(
  env: ExecutionEnv,
  cad: CadCommand,
  context: Context,
) {
  await expectSuccess(env, [...cad, "server", "start"], env.cwd, context);
}

export async function buildModel(
  env: ExecutionEnv,
  cad: CadCommand,
  source: { directory: string; script: string; model: string },
  context: Context,
): Promise<string> {
  const output = await expectSuccess(
    env,
    [...cad, "run", source.script],
    source.directory,
    context,
  );
  const built = [...output.matchAll(BUILT_MODEL)].map((match) => match.groups);
  const id = built.find((groups) => groups?.model === source.model)?.id;
  if (id === undefined) {
    const names = built.map((groups) => groups?.model).join(", ");
    throw new CadCommandError(
      `${source.script} did not build a model named ${source.model}. It built: ${names || "nothing"}`,
    );
  }
  return id;
}

export async function inspectModel(
  env: ExecutionEnv,
  cad: CadCommand,
  id: string,
  cwd: string,
  context: Context,
) {
  const output = await expectSuccess(
    env,
    [...cad, "model", "inspect", id, "--json"],
    cwd,
    context,
  );
  return parseJson(Inspection, output, "cad model inspect");
}

export async function checkPrinting(
  env: ExecutionEnv,
  cad: CadCommand,
  id: string,
  print: { technology: string; material: string; buildVolume: string | null },
  cwd: string,
  context: Context,
) {
  const command = [
    ...cad,
    "model",
    "dfm",
    id,
    "--process",
    "printing",
    "--technology",
    print.technology,
    "--material",
    print.material,
    ...(print.buildVolume === null
      ? []
      : ["--build-volume", print.buildVolume]),
    "--json",
  ];
  const result = await execute(env, command, cwd, context);
  const status = printStatus(result.exitCode);
  if (status === undefined) {
    throw new CadCommandError(
      `cad model dfm exited with ${result.exitCode}\n${tail(result.stdout + result.stderr)}`,
    );
  }
  const report = parseJson(PrintCheck, result.stdout, "cad model dfm");
  return {
    status,
    summary: report.summary,
    findings: report.findings
      .filter((finding) => finding.severity !== "info")
      .map((finding) => ({
        severity: finding.severity,
        code: finding.code,
        message: finding.message,
        location: finding.location ?? null,
        hint: finding.hint ?? null,
      })),
  };
}

function printStatus(exitCode: number): CadPrintCheck["status"] | undefined {
  switch (exitCode) {
    case 0:
      return "passed";
    case 1:
      return "failed";
    case 3:
      return "not_checked";
    default:
      return undefined;
  }
}

const EXPORTS = {
  glb: { name: "model.glb", mimeType: "model/gltf-binary" },
  step: { name: "model.step", mimeType: "model/step" },
  stl: { name: "model.stl", mimeType: "model/stl" },
  threeMf: { name: "model.3mf", mimeType: "model/3mf" },
  snapshot: { name: "snapshot.png", mimeType: "image/png" },
} as const;

export async function exportModel(
  env: ExecutionEnv,
  cad: CadCommand,
  id: string,
  directory: string,
  context: Context,
) {
  const { glb, step, stl, threeMf, snapshot } = EXPORTS;
  await expectSuccess(
    env,
    [
      ...cad,
      "model",
      "export",
      id,
      glb.name,
      step.name,
      stl.name,
      threeMf.name,
    ],
    directory,
    context,
  );
  await expectSuccess(
    env,
    [...cad, "model", "snapshot", id, snapshot.name],
    directory,
    context,
  );
  const describe = async (file: {
    name: string;
    mimeType: string;
  }): Promise<CadFile> => {
    const path = await joinPath(env, [directory, file.name], context);
    const info = await expectOk(env.fileInfo(path, context));
    return { path, mimeType: file.mimeType, size: info.size };
  };
  return {
    glb: await describe(glb),
    step: await describe(step),
    stl: await describe(stl),
    threeMf: await describe(threeMf),
    snapshot: await describe(snapshot),
  };
}
