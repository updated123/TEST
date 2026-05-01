import { describe, expect, it } from "bun:test";

import {
  deliveryCompletionClaimsRepoDiff,
  shouldRequestReworkForMissingDeliveryDiff,
} from "./delivery-diff-gate";

describe("delivery diff gate", () => {
  it("treats claimed delivery changes without a clean workspace diff as rework", () => {
    expect(
      shouldRequestReworkForMissingDeliveryDiff({
        objectiveMode: "delivery",
        executionMode: "worktree",
        outcome: "approved",
        reviewStatus: "approved",
        workspaceDirty: false,
        completion: {
          changed: ["apps/start/src/components/chat/chat-welcome-screen.tsx"],
          proof: ["diff --git a/file b/file"],
        },
      }),
    ).toBe(true);
  });

  it("does not block legitimate no-op completions or dirty workspaces", () => {
    expect(
      shouldRequestReworkForMissingDeliveryDiff({
        objectiveMode: "delivery",
        executionMode: "worktree",
        outcome: "approved",
        reviewStatus: "approved",
        workspaceDirty: false,
        completion: {
          changed: [],
          proof: [
            "Checked the current behavior and no code change is required.",
          ],
        },
      }),
    ).toBe(false);

    expect(
      shouldRequestReworkForMissingDeliveryDiff({
        objectiveMode: "delivery",
        executionMode: "worktree",
        outcome: "approved",
        reviewStatus: "approved",
        workspaceDirty: true,
        completion: {
          changed: ["apps/start/src/components/chat/chat-welcome-screen.tsx"],
          proof: [],
        },
      }),
    ).toBe(false);
  });

  it("recognizes diff evidence even when changed files are malformed", () => {
    expect(
      deliveryCompletionClaimsRepoDiff({
        changed: [],
        proof: ["M apps/start/src/components/chat/chat-welcome-screen.tsx"],
      }),
    ).toBe(true);
  });
});
