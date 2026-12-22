# @aliou/pi-durable-cad

Design 3D-printable parts in a conversation. The main agent hands jobs to a CAD agent, and an independent reviewer looks for ways the result hurts someone or breaks. Every revision is built, measured, checked for printing, and exported by the extension, and its files and findings are in documents a user interface can follow.

## Usage

The conversation's environment needs the [`cad`](https://github.com/earthtojake/text-to-cad) command and tools to write files and run commands, such as pi-durable's `CodingTools`.

```ts
import { createCadExtension } from "@aliou/pi-durable-cad";
import { CodingTools } from "@earendil-works/pi-durable/tools";

registry.install(CodingTools);
registry.install(createCadExtension({ reviewer: { model: reviewerModel } }));
```

| Option | Default | Meaning |
|---|---|---|
| `command` | `["cad"]` | Program and leading arguments that run `cad`. |
| `reviewer.model` | the conversation's model | Model that reviews. A model from another provider shares fewer blind spots with the CAD agent. |
| `reviewer.extensions`, `reviewer.tools` | none | Extra capabilities for the reviewer, such as web search. `extensions` names the extensions that provide `tools`. |

`cad` runs a server as the user who starts it, with that user's file access. Install the extension in a sandboxed environment when the agent's commands must be contained.

`cad` updates itself by default. Pin the version the test suite runs against:

```bash
uv tool install cad==0.11.30
cad update auto off
```

## How a design is made

```text
cad_build(design, title, brief)                      main agent; returns at once
  → cad.job task, background
    → fork of the conversation: the CAD agent writes the model in work/
      → cad_submit_revision
        → copy work/ to revision/source/, then build that copy
        → measure, check for printing            a failure goes back to the CAD agent
        → export GLB, STEP, STL, 3MF, PNG
        → commit CadRevisionDoc, CadDesignsDoc, CadJobsDoc
    → report arrives in the conversation as a follow-up input

cad_review(design)                                   main agent; returns at once
  → cad.job task, background
    → fresh conversation: the user's messages, the build instructions, measured facts
      → cad_examine, cad_read                   the frozen revision only
      → cad_submit_review
        → commit findings and verdict
    → report arrives in the conversation as a follow-up input
```

- The conversation stays usable while a job runs. A design has at most one running job.
- The CAD agent sees the conversation up to the user's latest message. The reviewer sees no assistant messages, and none of the CAD agent's summary or assumptions.
- The reviewer has no shell and no tool that writes to the design.
- A printing check that does not pass refuses the revision unless the CAD agent states why it still prints; the reason is stored in `printCheck.acceptedBecause`.
- A review with a `critical` or `high` finding has the verdict `blocking`.
- A later `cad_build` for the same design starts from the latest revision's source and adds a revision. The extension never changes an earlier revision, but its files are in the agent's environment, where an agent with a shell can reach them.
- A job always ends as `completed`, `failed`, or `stopped`; `message` says why it failed.
- Jobs survive a restart. Aborting the conversation leaves them running; `abort(context, { background: true })` stops them.

Checks and reviews are estimates. The stress solver treats a print as solid and equally strong in every direction. Test anything that carries weight or affects safety.

## Documents

All three belong to the conversation that called `cad_build`. Follow them with `harness.watchDoc` or `harness.observeDoc`.

| Document | Kind | Holds | In a fork |
|---|---|---|---|
| `CadDesignsDoc` | `cad.designs` | Each design's title and its revisions: key, number, snapshot, verdict | as of the fork point |
| `CadJobsDoc` | `cad.jobs` | Each job's kind, status, stage, child conversation, and result | empty |
| `CadRevisionDoc` | `cad.revision`, a family keyed by revision key | One revision: files, measurements, parameters, printing check, assumptions, assembly steps, reviews | as of the fork point |

```ts
const designs = await harness.snapshot(CadDesignsDoc, conversationId, context);
const latest = designs?.designs["wall-hook"]?.revisions.at(-1);
const revision =
  latest && (await harness.snapshot(CadRevisionDoc, conversationId, latest.key, context));
```

For a preview:

- **Model.** `files.glb` is the mesh to display: glTF 2.0, Y up, in metres, with a node per part. Measurements and parameters are in millimetres, Z up. `files.snapshot` is a PNG for lists and clients without 3D.
- **Files.** Documents hold references, never bytes. A `CadFile` has an absolute `path`, a `mimeType`, and a `size`. Paths are in the file system named by the revision's `environment`, under `.cad/<design>/<job>/` in the conversation's working directory. The extension writes a revision's files once, so a client can cache them by revision key.
- **Progress.** A job's `stage` is `working`, `building`, `checking`, or `exporting`. Its `conversationId` is the child agent's transcript.
- **Links from the transcript.** The result `details` of `cad_build` and `cad_review` are `{ job, design, conversationId }`. A report is an entry of kind `cad.report` with data `{ job }`, where `job` is a key of `CadJobsDoc`.
