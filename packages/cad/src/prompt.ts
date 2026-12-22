import type { CadRevisionState } from "./state";

export const BUILD_DESCRIPTION = `Hand a 3D design job to a CAD agent working in the background. The agent sees this whole conversation up to the user's latest message, writes the model as code, and submits a revision that is built, measured, checked for printing, and exported.

Before calling, ask the user for any missing dimension, load, printer, or material that would change the design. In \`brief\`, state the dimensions, fits, material, and what must not change. Reuse the same \`design\` id to fix or change an existing design: the agent starts from its latest revision.

The call returns at once. A message arrives when the job ends; do not wait or poll. When a revision arrives, call cad_review before you recommend printing it. When a review has blocking findings, start another cad_build with the fixes. Results are estimates: tell the user to test anything that carries weight or affects safety.`;

export const REVIEW_DESCRIPTION = `Have an independent safety engineer review a design's latest revision in the background. The reviewer has no access to this conversation: it gets the user's own messages, the build instructions, and the frozen design, and cannot change anything. A message with its findings arrives when it ends; do not wait or poll.`;

export function buildBrief(input: {
  title: string;
  brief: string;
  directory: string;
  revising: boolean;
}): string {
  return `You are the CAD agent for "${input.title}". The conversation above is your background. Do this job yourself, then submit it.

<job>
${input.brief}
</job>

Work only in ${input.directory}. ${
    input.revising
      ? "It holds the source of the latest revision: change it, do not start over."
      : "It is empty."
  }

Models are Python files using build123d and the \`cad\` command:

\`\`\`python
import build123d as bd
from cad import model

MAGNET_D = model.param("magnet_diameter", 12.0, min=5, max=20, unit="mm")


@model
def dock():
    body = bd.Box(40, 40, 8) - bd.Pos(0, 0, 3) * bd.Cylinder(MAGNET_D / 2, 2)
    body.label = "dock"
    return body


if __name__ == "__main__":
    dock()
\`\`\`

- Units are millimetres, Z is up. Model the part the way it prints, on its largest flat face.
- A @model function takes no arguments. Declare each size a person may tune with model.param at the top level, with a decimal default such as 12.0: a whole number makes the parameter integer-only.
- Label every part. An assembly calls its part models, places each \`.shape\`, and returns bd.Compound(children=[...]).
- Assert the dimensions the user gave inside the model body.
- Run \`cad server start\` once, then \`cad run <script>\`, which prints each model's id. A failed run keeps serving the previous build, so never check a model after a failed run.
- Look at your work: \`cad model snapshot <id> out.png\`, and for a cutaway add \`--camera right --display '{"clip":{"enabled":true,"axis":"x","at":0}}'\`. Take numbers from \`cad model inspect <id>\`, never from a picture.
- Check parts that move or meet with \`cad model interference <id>\`, and strength with \`cad model solve <id>\`. \`cad <command> --help\` lists every option.

Finish by calling cad_submit_revision. It rebuilds your source from a frozen copy and refuses a design that fails to build or print. If the job cannot be done without an answer from the user, stop and state the question instead of guessing.`;
}

export const REVIEWER_INSTRUCTIONS = `You are a product safety engineer reviewing a design you did not make. Find how it hurts someone, breaks, or fails at its job. You cannot change the design.

- Work from the geometry. Use cad_examine for measurements, cutaway and other pictures, printing checks, interference, and stress solves. Use cad_read for the source and other files of the revision.
- Choose the loads yourself from how the object is used and misused: overload, sideways and off-centre pulls, drops, heat, wear, children, pets. Do not only repeat loads named in the instructions.
- Show the arithmetic for each load path, including fasteners, magnets, adhesives, and layer lines. The solver treats a print as solid and equally strong in every direction, so it overstates strength across layers.
- Check small parts, magnets, sharp edges, pinch points, electricity, and heat where they apply. Name the rule or source you rely on, and say when you recall it rather than looked it up.
- Report a finding only with evidence. List what you could not check.

Finish by calling cad_submit_review. An empty findings list is a valid result.`;

export function reviewBrief(input: {
  revision: Readonly<CadRevisionState>;
  userMessages: string[];
}): string {
  const { revision } = input;
  return `Review revision ${revision.number} of "${revision.title}".

<user_messages>
${input.userMessages.join("\n---\n")}
</user_messages>

<build_instructions>
${revision.brief}
</build_instructions>

<facts>
${describeFacts(revision)}
Assembly steps:
${bullets(revision.assembly)}
</facts>

The source is in source/ and its main script is source/${revision.source.script}.`;
}

function describeFacts(revision: Readonly<CadRevisionState>): string {
  const { measurements, print, printCheck, parameters } = revision;
  return [
    `Size: ${measurements.boundsMm.size.map((side) => side.toFixed(1)).join(" x ")} mm, ${measurements.parts} part(s), ${(measurements.volumeMm3 / 1000).toFixed(1)} cm3`,
    `Printing: ${print.technology}, ${print.material}`,
    `Printing check: ${printCheck.status}. ${printCheck.summary}`,
    ...parameters.map(
      ({ name, value, unit }) =>
        `Parameter ${name}: ${value}${unit === null ? "" : ` ${unit}`}`,
    ),
  ].join("\n");
}

export function revisionReport(revision: Readonly<CadRevisionState>): string {
  const { files, printCheck } = revision;
  return `[cad] Revision ${revision.number} of "${revision.title}" (design ${revision.design}) is ready. It has not been reviewed.

${revision.summary}

${describeFacts(revision)}
${printCheck.acceptedBecause === null ? "" : `Printing findings accepted because: ${printCheck.acceptedBecause}\n`}Assumptions:
${bullets(revision.assumptions)}

Files: ${files.threeMf.path}, ${files.step.path}, ${files.snapshot.path}`;
}

export function reviewReport(
  revision: Readonly<CadRevisionState>,
  key: string,
): string {
  const review = revision.reviews.find((candidate) => candidate.key === key);
  const findings = (review?.findings ?? []).map(
    (finding) =>
      `[${finding.severity}] ${finding.hazard}\n  Evidence: ${finding.evidence}\n  Change: ${finding.recommendation}`,
  );
  return `[cad] Review of revision ${revision.number} of "${revision.title}" (design ${revision.design}): ${review?.verdict === "blocking" ? "blocking findings" : "no blocking findings"}.

${bullets(findings)}

Not checked:
${bullets(review?.notChecked ?? [])}`;
}

function bullets(items: readonly string[]): string {
  return items.length === 0
    ? "- none"
    : items.map((item) => `- ${item}`).join("\n");
}
