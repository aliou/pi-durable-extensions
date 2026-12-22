import { defineTool } from "@earendil-works/pi-durable";
import { arr, obj, str } from "@earendil-works/pi-schema";
import { currentJob } from "./conversation";
import { CAD_SUBMIT_REVIEW_TOOL_NAME } from "./names";
import {
  CadDesignsDoc,
  CadJobsDoc,
  CadReviewFinding,
  CadRevisionDoc,
  type CadVerdict,
} from "./state";

const BLOCKING = ["critical", "high"];

export const SubmitReviewTool = defineTool({
  name: CAD_SUBMIT_REVIEW_TOOL_NAME,
  description:
    "Submit your findings and end the review. A critical or high finding blocks the design.",
  parameters: obj({
    findings: arr(CadReviewFinding, { description: "Most severe first." }),
    notChecked: arr(str(), {
      description: "What you could not check and what it would take.",
    }),
  }),
  deferred: true,
  executionMode: "sequential",
  replay: "safe",
  execute: async (args, api, context) => {
    const createdAt = new Date(api.now()).toISOString();
    const verdict: CadVerdict = args.findings.some(({ severity }) =>
      BLOCKING.includes(severity),
    )
      ? "blocking"
      : "clear";
    const { key, job, parent } = await currentJob(api, context);
    const { revisionKey } = job;
    const reviewed =
      revisionKey === null
        ? undefined
        : await api.snapshot(CadRevisionDoc, parent, revisionKey, context);
    if (
      job.kind !== "review" ||
      revisionKey === null ||
      reviewed === undefined
    ) {
      throw new Error("This is not a review job");
    }
    await api.commit(async (tx) => {
      const { jobs } = await tx.doc(CadJobsDoc, parent);
      const running = jobs[key];
      if (running?.status === "running") {
        const revision = await tx.doc(
          CadRevisionDoc,
          parent,
          revisionKey,
          reviewed,
        );
        revision.reviews.push({
          key,
          conversationId: api.conversationId,
          verdict,
          findings: args.findings,
          notChecked: args.notChecked,
          createdAt,
        });
        const { designs } = await tx.doc(CadDesignsDoc, parent);
        const listed = designs[job.design]?.revisions.find(
          (candidate) => candidate.key === revisionKey,
        );
        if (listed !== undefined) listed.verdict = verdict;
        running.status = "completed";
        running.endedAt = createdAt;
      }
    }, context);
    return {
      output: [{ type: "text", text: "Review submitted" }],
      details: { job: key, design: job.design },
      control: { terminate: true },
    };
  },
});
