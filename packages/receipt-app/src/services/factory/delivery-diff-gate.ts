import type {
  FactoryObjectiveMode,
  FactoryTaskCompletionRecord,
  FactoryTaskExecutionMode,
  FactoryTaskResultOutcome,
} from "../../modules/factory";

type MissingDeliveryDiffInput = {
  readonly objectiveMode: FactoryObjectiveMode;
  readonly executionMode: FactoryTaskExecutionMode;
  readonly outcome: FactoryTaskResultOutcome;
  readonly reviewStatus: "approved" | "changes_requested" | "rejected";
  readonly workspaceDirty: boolean;
  readonly completion: Pick<FactoryTaskCompletionRecord, "changed" | "proof">;
};

const CHANGE_PROOF_RE =
  /\b(?:diff --git|git diff|changed files?|updated|removed|deleted|added|created|modified)\b/i;
const GIT_STATUS_CHANGE_RE = /(?:^|\n)\s*(?:[MADRCU?]{1,2}|\?\?)\s+\S/;

export const deliveryCompletionClaimsRepoDiff = (
  completion: Pick<FactoryTaskCompletionRecord, "changed" | "proof">,
): boolean => {
  if (completion.changed.some((item) => item.trim().length > 0)) return true;
  return completion.proof.some(
    (item) => CHANGE_PROOF_RE.test(item) || GIT_STATUS_CHANGE_RE.test(item),
  );
};

export const shouldRequestReworkForMissingDeliveryDiff = (
  input: MissingDeliveryDiffInput,
): boolean =>
  input.objectiveMode === "delivery" &&
  input.executionMode === "worktree" &&
  input.outcome === "approved" &&
  input.reviewStatus === "approved" &&
  !input.workspaceDirty &&
  deliveryCompletionClaimsRepoDiff(input.completion);
