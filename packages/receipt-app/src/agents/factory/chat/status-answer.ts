import type { FactoryObjectiveDetail } from "../../../services/factory-types";

export type FactoryObjectiveStatusAnswer = {
  readonly text: string;
  readonly note: string;
};

const normalizeText = (value: string | undefined): string | undefined =>
  value?.replace(/\s+/g, " ").trim() || undefined;

const titleForObjective = (objective: Pick<FactoryObjectiveDetail, "title" | "objectiveId">): string =>
  normalizeText(objective.title) ?? objective.objectiveId;

const statusPhrase = (objective: Pick<FactoryObjectiveDetail, "status" | "phase" | "phaseDetail">): string => {
  const phase = objective.phaseDetail ?? objective.phase;
  return phase && phase !== objective.status
    ? `${objective.status} (${phase})`
    : objective.status;
};

const terminalReportText = (objective: FactoryObjectiveDetail): string | undefined =>
  objective.latestHandoff?.renderedBody?.trim()
  ?? normalizeText(objective.latestSummary)
  ?? normalizeText(objective.investigation?.finalReport?.conclusion)
  ?? normalizeText(objective.latestHandoff?.summary);

const activeProgressText = (objective: FactoryObjectiveDetail): string | undefined =>
  normalizeText(objective.latestSummary)
  ?? normalizeText(objective.nextAction)
  ?? normalizeText(objective.latestDecision?.summary)
  ?? normalizeText(objective.recentReceipts.at(-1)?.summary);

const startsWithExplicitStatusAsk = (value: string): boolean =>
  /\b(is|are|was|were|did|does|has|have|will|can|could|should|would)\b.{0,80}\b(still running|running|done|finish(?:ed)?|complete(?:d)?|active|stuck|failed|blocked|stopped)\b/i.test(value)
  || /\b(how('| i)?s|how is|what is|what's)\b.{0,80}\b(going|status|progress|state|happening|latest)\b/i.test(value)
  || /\b(status|progress|latest state|current state)\b/i.test(value);

const looksLikeNewWorkRequest = (value: string): boolean =>
  /\b(fix|implement|add|change|update|refactor|wire|make|create|run|rerun|retry|debug|investigate|audit|test|check)\b/i.test(value)
  && !/\b(status|progress|latest state|current state|still running|is it done|did it finish|what happened)\b/i.test(value);

export const isFactoryObjectiveStatusQuestion = (problem: string): boolean => {
  const normalized = normalizeText(problem) ?? "";
  if (!normalized) return false;
  return startsWithExplicitStatusAsk(normalized) && !looksLikeNewWorkRequest(normalized);
};

export const formatFactoryObjectiveStatusAnswer = (
  objective: FactoryObjectiveDetail,
): FactoryObjectiveStatusAnswer => {
  const title = titleForObjective(objective);
  const status = statusPhrase(objective);
  const objectiveLine = `Objective: \`${objective.objectiveId}\``;

  if (objective.status === "completed") {
    const report = terminalReportText(objective);
    return {
      text: [
        `No. \`${title}\` completed.`,
        report,
        objectiveLine,
      ].filter(Boolean).join("\n\n"),
      note: `${objective.objectiveId} completed`,
    };
  }

  if (objective.status === "failed" || objective.status === "canceled") {
    const detail = normalizeText(objective.blockedReason)
      ?? normalizeText(objective.latestSummary)
      ?? normalizeText(objective.latestHandoff?.summary)
      ?? "Receipt marked the objective as terminal.";
    return {
      text: [
        `No. \`${title}\` is ${status}.`,
        detail,
        objectiveLine,
      ].join("\n\n"),
      note: `${objective.objectiveId} ${objective.status}`,
    };
  }

  if (objective.status === "blocked") {
    const detail = normalizeText(objective.blockedReason)
      ?? normalizeText(objective.blockedExplanation?.summary)
      ?? activeProgressText(objective)
      ?? "Receipt is waiting for operator guidance before continuing.";
    return {
      text: [
        `No. \`${title}\` is blocked.`,
        detail,
        objectiveLine,
      ].join("\n\n"),
      note: `${objective.objectiveId} blocked`,
    };
  }

  const progress = activeProgressText(objective) ?? "Receipt has not projected a newer progress message yet.";
  return {
    text: [
      `Yes. \`${title}\` is still ${status}.`,
      progress,
      objectiveLine,
    ].join("\n\n"),
    note: `${objective.objectiveId} still ${objective.status}`,
  };
};

export const formatFactoryObjectiveBudgetAnswer = (
  objective: FactoryObjectiveDetail,
  problem?: string,
): FactoryObjectiveStatusAnswer => {
  const request = normalizeText(problem);
  if (request && isFactoryObjectiveStatusQuestion(request)) {
    return formatFactoryObjectiveStatusAnswer(objective);
  }

  const title = titleForObjective(objective);
  const objectiveLine = `Objective: \`${objective.objectiveId}\``;

  if (objective.status === "blocked") {
    const detail = normalizeText(objective.blockedReason)
      ?? normalizeText(objective.blockedExplanation?.summary)
      ?? activeProgressText(objective)
      ?? "Receipt is waiting for operator guidance before continuing.";
    return {
      text: [
        `The tracked objective \`${title}\` is blocked.`,
        detail,
        objectiveLine,
        "React to the objective with follow-up guidance to continue the work.",
      ].join("\n\n"),
      note: `${objective.objectiveId} blocked`,
    };
  }

  if (objective.status === "completed") {
    const report = terminalReportText(objective);
    return {
      text: [
        `The tracked objective \`${title}\` completed.`,
        report,
        objectiveLine,
      ].filter(Boolean).join("\n\n"),
      note: `${objective.objectiveId} completed`,
    };
  }

  if (objective.status === "failed" || objective.status === "canceled") {
    const detail = normalizeText(objective.blockedReason)
      ?? normalizeText(objective.latestSummary)
      ?? normalizeText(objective.latestHandoff?.summary)
      ?? "Receipt marked the objective as terminal.";
    return {
      text: [
        `The tracked objective \`${title}\` is ${statusPhrase(objective)}.`,
        detail,
        objectiveLine,
      ].join("\n\n"),
      note: `${objective.objectiveId} ${objective.status}`,
    };
  }

  const progress = activeProgressText(objective) ?? "Receipt has not projected a newer progress message yet.";
  return {
    text: [
      `The tracked objective \`${title}\` is still ${statusPhrase(objective)}.`,
      progress,
      objectiveLine,
    ].join("\n\n"),
    note: `${objective.objectiveId} still ${objective.status}`,
  };
};
