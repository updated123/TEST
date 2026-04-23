import { describe, expect, it } from "bun:test";

import { renderFactoryObjectiveHandoff } from "./objective-handoff-renderer";

describe("renderFactoryObjectiveHandoff", () => {
  it("prefers investigation report sections over short presentation handoff hints", () => {
    const rendered = renderFactoryObjectiveHandoff({
      objectiveId: "objective_test",
      title: "Read-only audit",
      objectiveMode: "investigation",
      status: "completed",
      summary: "Short conclusion.",
      sourceUpdatedAt: 1,
      task: {
        taskId: "task_01",
        candidateId: "candidate_01",
        handoff: "Short worker handoff.",
        presentation: {
          kind: "inline",
          renderHint: "list",
          inlineBody: "Short presentation body.",
        },
      },
      report: {
        conclusion: "Full audit conclusion.",
        evidence: [{
          title: "S3 guardrail",
          summary: "Account-level S3 public access block is missing.",
          detail: "Command: aws s3control get-public-access-block.",
        }],
        scriptsRun: [{
          command: "aws s3control get-public-access-block --account-id 123",
          summary: "NoSuchPublicAccessBlockConfiguration",
          status: "error",
        }],
        disagreements: [],
        nextSteps: ["Enable account-level public access block."],
      },
      artifacts: [],
    });

    expect(rendered).toContain("Summary\nFull audit conclusion.");
    expect(rendered).toContain("Evidence\n- S3 guardrail: Account-level S3 public access block is missing.");
    expect(rendered).toContain("Scripts Run\n- error: aws s3control get-public-access-block --account-id 123");
    expect(rendered).not.toContain("Changed\n- none recorded");
    expect(rendered).not.toContain("Handoff\nFull audit conclusion.");
    expect(rendered).not.toContain("Short presentation body.");
    expect(rendered).not.toContain("Short worker handoff.");
  });
});
