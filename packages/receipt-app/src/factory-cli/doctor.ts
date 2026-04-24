import fs from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { llmStructured } from "../adapters/openai";
import { readFactoryParsedRun, type FactoryParsedRun, type FactoryParsedTaskRun } from "./parse";
import { readFactoryReceiptInvestigation, type FactoryReceiptInvestigation } from "./investigate";
import { readFactoryReceiptAudit, type FactoryReceiptAuditReport } from "./audit";

const DOCTOR_SCHEMA = z.object({
  verdict: z.enum(["accept", "steer", "react", "requeue", "investigate_more"]),
  confidence: z.enum(["high", "medium", "low"]),
  principalSummary: z.string(),
  memoryReview: z.object({
    score: z.number().min(0).max(100),
    findings: z.array(z.string()),
    staleOrIrrelevantItems: z.array(z.string()),
    missingMemory: z.array(z.string()),
    recommendation: z.string(),
  }),
  contextReview: z.object({
    score: z.number().min(0).max(100),
    findings: z.array(z.string()),
    missingContext: z.array(z.string()),
    profileFit: z.string(),
    recommendation: z.string(),
  }),
  answerReview: z.object({
    score: z.number().min(0).max(100),
    satisfiedRequirements: z.array(z.string()),
    missingRequirements: z.array(z.string()),
    outputShapeIssues: z.array(z.string()),
    evidenceGaps: z.array(z.string()),
  }),
  recommendedAction: z.object({
    action: z.enum(["accept", "steer", "react", "requeue", "investigate_more"]),
    operatorCommand: z.string().nullable(),
    suggestedNote: z.string().nullable(),
    rationale: z.string(),
  }),
});

export type FactoryDoctorReview = z.infer<typeof DOCTOR_SCHEMA>;

export type FactoryDoctorEvidence = {
  readonly requestedId?: string;
  readonly generatedAt: number;
  readonly repoRoot: string;
  readonly dataDir: string;
  readonly resolved: FactoryParsedRun["resolved"];
  readonly links: FactoryParsedRun["links"];
  readonly summary: FactoryParsedRun["summary"];
  readonly inputs: FactoryParsedRun["inputs"];
  readonly outputs: FactoryParsedRun["outputs"];
  readonly warnings: ReadonlyArray<string>;
  readonly deterministicSignals: {
    readonly memoryScopeIssues: ReadonlyArray<string>;
    readonly contextIssues: ReadonlyArray<string>;
    readonly profileIssues: ReadonlyArray<string>;
    readonly outputShapeSignals: ReadonlyArray<string>;
    readonly evidenceSignals: ReadonlyArray<string>;
  };
  readonly packet?: {
    readonly contextSummaryPath?: string;
    readonly contextSummaryPreview?: string;
    readonly contextPackPath?: string;
    readonly contextPackSummary?: unknown;
    readonly memoryConfigPath?: string;
    readonly memoryConfig?: unknown;
    readonly promptPath?: string;
    readonly promptPreview?: string;
    readonly resultPath?: string;
    readonly result?: unknown;
    readonly lastMessagePath?: string;
    readonly lastMessagePreview?: string;
    readonly receiptCliPath?: string;
    readonly receiptCliPreview?: string;
  };
  readonly investigation: {
    readonly objectiveMode: string;
    readonly assessment: FactoryReceiptInvestigation["assessment"];
    readonly packetContext?: FactoryReceiptInvestigation["packetContext"];
    readonly anomalies: ReadonlyArray<FactoryReceiptInvestigation["anomalies"][number]>;
    readonly recommendations: FactoryReceiptInvestigation["recommendations"];
    readonly audit?: FactoryReceiptInvestigation["audit"];
  };
  readonly audit?: {
    readonly summary: FactoryReceiptAuditReport["summary"];
    readonly memoryHygiene: FactoryReceiptAuditReport["memoryHygiene"];
    readonly improvements: FactoryReceiptAuditReport["improvements"];
    readonly objective?: FactoryReceiptAuditReport["objectives"][number];
  };
};

export type FactoryDoctorReport = {
  readonly kind: "factory.doctor";
  readonly evidence: FactoryDoctorEvidence;
  readonly review: FactoryDoctorReview;
  readonly artifactRefs: {
    readonly jsonPath?: string;
    readonly textPath?: string;
  };
};

const clip = (value: string | undefined, max: number): string | undefined => {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

const compactContextPack = (value: unknown): unknown => {
  const pack = asRecord(value);
  if (!pack) return value;
  const profile = asRecord(pack.profile);
  const task = asRecord(pack.task);
  const memory = asRecord(pack.memory);
  const contextSources = asRecord(pack.contextSources);
  const objectiveSlice = asRecord(pack.objectiveSlice);
  return {
    objectiveId: pack.objectiveId,
    title: pack.title,
    objectiveMode: pack.objectiveMode,
    prompt: clip(asString(pack.prompt), 800),
    profile: profile
      ? {
          rootProfileId: profile.rootProfileId,
          rootProfileLabel: profile.rootProfileLabel,
          selectedSkills: profile.selectedSkills,
        }
      : undefined,
    task: task
      ? {
          taskId: task.taskId,
          title: task.title,
          prompt: clip(asString(task.prompt), 800),
          workerType: task.workerType,
          executionMode: task.executionMode,
          status: task.status,
          candidateId: task.candidateId,
        }
      : undefined,
    memory,
    contextSources,
    objectiveSlice: objectiveSlice
      ? {
          frontierTasks: objectiveSlice.frontierTasks,
          recentCompletedTasks: objectiveSlice.recentCompletedTasks,
          objectiveMemorySummary: clip(asString(objectiveSlice.objectiveMemorySummary), 800),
          integrationMemorySummary: clip(asString(objectiveSlice.integrationMemorySummary), 800),
        }
      : undefined,
  };
};

const looksFactorySelfImprovementObjective = (text: string): boolean =>
  /\b(factory|receipt|agent|worker|doctor|orchestrator|packet|memory|objective|controller)\b|context\s+(?:pack|packet)/i
    .test(text);

const selectTaskRun = (parsed: FactoryParsedRun): FactoryParsedTaskRun | undefined => {
  const taskId = parsed.links.taskId;
  const candidateId = parsed.links.candidateId;
  const matching = parsed.taskRuns.filter((run) =>
    (!taskId || run.taskId === taskId) && (!candidateId || run.candidateId === candidateId)
  );
  return matching.at(-1) ?? parsed.taskRuns.at(-1);
};

const memoryScopeStrings = (memoryConfig: unknown): ReadonlyArray<string> => {
  const record = asRecord(memoryConfig);
  const scopes = Array.isArray(record?.scopes) ? record.scopes : [];
  return scopes
    .map((item) => asString(asRecord(item)?.scope) ?? (typeof item === "string" ? item : undefined))
    .filter((item): item is string => Boolean(item));
};

export const detectDoctorMemoryScopeIssues = (input: {
  readonly memoryConfig?: unknown;
  readonly contextPack?: unknown;
}): ReadonlyArray<string> => {
  const issues: string[] = [];
  const scopes = memoryScopeStrings(input.memoryConfig);
  const contextSources = asRecord(asRecord(input.contextPack)?.contextSources);
  const repoSharedMemoryScope = asString(contextSources?.repoSharedMemoryScope);
  const allScopes = [...scopes, repoSharedMemoryScope].filter((item): item is string => Boolean(item));
  if (allScopes.includes("factory/repo/shared")) {
    issues.push("Repo-shared worker memory uses legacy factory/repo/shared instead of repos/<repoKey>/shared.");
  }
  if (allScopes.some((scope) => /^repos\/[^/]+\/shared$/u.test(scope))) {
    // Presence of the corrected scope is positive; do not add an issue.
  } else if (repoSharedMemoryScope || scopes.some((scope) => scope.includes("repo"))) {
    issues.push("No repo-keyed shared memory scope was visible in the packet.");
  }
  return issues;
};

export const detectDoctorContextIssues = (input: {
  readonly taskRun: FactoryParsedTaskRun | undefined;
  readonly prompt?: string;
}): ReadonlyArray<string> => {
  const { taskRun } = input;
  if (!taskRun) return ["No Factory task run packet was found for the target."];
  const issues: string[] = [];
  if (!taskRun.contextPack.resolvedPath && !taskRun.contextPack.originalPath) issues.push("Missing context-pack artifact.");
  if (!taskRun.contextSummary.resolvedPath && !taskRun.contextSummary.originalPath) issues.push("Missing context summary artifact.");
  if (!taskRun.memoryScript.resolvedPath && !taskRun.memoryScript.originalPath) issues.push("Missing generated memory script.");
  if (!taskRun.receiptCli.resolvedPath && !taskRun.receiptCli.originalPath) issues.push("Missing generated Receipt CLI surface.");
  const contextText = `${taskRun.contextSummary.text ?? ""}\n${JSON.stringify(taskRun.contextPack.json ?? {})}`;
  if (
    /Repo-wide improvement signal:|Recent audit signals:/i.test(contextText)
    && !looksFactorySelfImprovementObjective(input.prompt ?? "")
  ) {
    issues.push("Packet includes Factory self-improvement or audit memory for an unrelated target-repo objective.");
  }
  return issues;
};

export const detectDoctorProfileIssues = (input: {
  readonly prompt?: string;
  readonly profileId?: string;
  readonly repoRoot: string;
}): ReadonlyArray<string> => {
  const prompt = input.prompt ?? "";
  const looksSoftware =
    /\b(repo|codebase|route|routes|endpoint|handler|controller|middleware|auth|authentication|api|service|package|module|test|typescript|python|go|schema|database)\b/i.test(prompt);
  if (looksSoftware && input.profileId === "generalist") {
    return ["Software/codebase investigation ran under generalist profile; software profile would better match principal-engineer review expectations."];
  }
  return [];
};

export const detectDoctorOutputShapeSignals = (input: {
  readonly prompt?: string;
  readonly finalText?: string;
  readonly result?: unknown;
}): ReadonlyArray<string> => {
  const signals: string[] = [];
  const prompt = input.prompt ?? "";
  const finalText = input.finalText ?? "";
  const wantsTable = /\b(chart|table|matrix|columns?)\b/i.test(prompt);
  if (wantsTable) {
    signals.push("User requested chart/table-shaped output.");
    const requiredColumns = [...prompt.matchAll(/\b(method|path|handler|controller|auth mechanism|purpose|middleware|guards?|totals?)\b/gi)]
      .map((match) => match[1]?.toLowerCase())
      .filter((item): item is string => Boolean(item));
    const missingColumns = [...new Set(requiredColumns)].filter((column) =>
      !new RegExp(column.replace(/\s+/g, "\\s+"), "i").test(finalText)
    );
    if (!/\|.+\|/u.test(finalText) && !/<table/i.test(finalText)) {
      signals.push("Final visible answer does not appear to contain a markdown or HTML table.");
    }
    if (missingColumns.length > 0) {
      signals.push(`Final visible answer may be missing requested table columns: ${missingColumns.join(", ")}.`);
    }
  }
  const result = asRecord(input.result);
  const presentation = asRecord(result?.presentation);
  const renderHint = asString(presentation?.renderHint);
  if (wantsTable && renderHint && renderHint !== "table") {
    signals.push(`Worker presentation renderHint was ${renderHint}, not table.`);
  }
  return signals;
};

const evidenceSignals = (investigation: FactoryReceiptInvestigation): ReadonlyArray<string> => {
  const signals: string[] = [];
  if (investigation.assessment.proofPresent) signals.push("Investigation assessment says proof is present.");
  if (investigation.canonicalEvidenceBundle) signals.push("Canonical evidence bundle is present.");
  if (investigation.assessment.notes.length > 0) signals.push(...investigation.assessment.notes.slice(0, 6));
  return signals;
};

export const buildFactoryDoctorEvidence = async (
  dataDir: string,
  repoRoot: string,
  requestedId?: string,
): Promise<FactoryDoctorEvidence> => {
  const parsed = await readFactoryParsedRun(dataDir, repoRoot, requestedId);
  const investigation = await readFactoryReceiptInvestigation(dataDir, repoRoot, requestedId);
  const objectiveId = parsed.links.objectiveId ?? investigation.links.objectiveId;
  const audit = objectiveId
    ? await readFactoryReceiptAudit(dataDir, repoRoot, 12, objectiveId).catch(() => undefined)
    : undefined;
  const taskRun = selectTaskRun(parsed);
  const contextPackJson = taskRun?.contextPack.json;
  const memoryConfigJson = taskRun?.memoryConfig.json;
  const profileId = asString(asRecord(asRecord(contextPackJson)?.profile)?.rootProfileId);
  const taskPrompt = parsed.inputs.taskPrompt ?? asString(asRecord(asRecord(contextPackJson)?.task)?.prompt);
  const finalText = parsed.outputs.finalResponse ?? parsed.outputs.lastMessage ?? parsed.outputs.latestSummary;
  const memoryScopeIssues = detectDoctorMemoryScopeIssues({
    memoryConfig: memoryConfigJson,
    contextPack: contextPackJson,
  });
  const contextIssues = detectDoctorContextIssues({
    taskRun,
    prompt: `${parsed.inputs.objectivePrompt ?? ""}\n${taskPrompt ?? ""}`,
  });
  const profileIssues = detectDoctorProfileIssues({
    prompt: `${parsed.inputs.objectivePrompt ?? ""}\n${taskPrompt ?? ""}`,
    profileId,
    repoRoot,
  });
  const outputShapeSignals = detectDoctorOutputShapeSignals({
    prompt: `${parsed.inputs.objectivePrompt ?? ""}\n${taskPrompt ?? ""}`,
    finalText,
    result: parsed.outputs.result,
  });

  return {
    requestedId,
    generatedAt: Date.now(),
    repoRoot,
    dataDir,
    resolved: parsed.resolved,
    links: parsed.links,
    summary: parsed.summary,
    inputs: parsed.inputs,
    outputs: {
      ...parsed.outputs,
      finalResponse: clip(parsed.outputs.finalResponse, 4_000),
      latestSummary: clip(parsed.outputs.latestSummary, 2_000),
      lastMessage: clip(parsed.outputs.lastMessage, 4_000),
    },
    warnings: [...parsed.warnings, ...investigation.warnings],
    deterministicSignals: {
      memoryScopeIssues,
      contextIssues,
      profileIssues,
      outputShapeSignals,
      evidenceSignals: evidenceSignals(investigation),
    },
    packet: taskRun
      ? {
          contextSummaryPath: taskRun.contextSummary.resolvedPath ?? taskRun.contextSummary.originalPath,
          contextSummaryPreview: clip(taskRun.contextSummary.text ?? taskRun.contextSummary.preview, 4_000),
          contextPackPath: taskRun.contextPack.resolvedPath ?? taskRun.contextPack.originalPath,
          contextPackSummary: compactContextPack(contextPackJson),
          memoryConfigPath: taskRun.memoryConfig.resolvedPath ?? taskRun.memoryConfig.originalPath,
          memoryConfig: memoryConfigJson,
          promptPath: taskRun.prompt.resolvedPath ?? taskRun.prompt.originalPath,
          promptPreview: clip(taskRun.prompt.text ?? taskRun.prompt.preview, 2_000),
          resultPath: taskRun.resultFile.resolvedPath ?? taskRun.resultFile.originalPath,
          result: taskRun.resultFile.json,
          lastMessagePath: taskRun.lastMessage.resolvedPath ?? taskRun.lastMessage.originalPath,
          lastMessagePreview: clip(taskRun.lastMessage.text ?? taskRun.lastMessage.preview, 4_000),
          receiptCliPath: taskRun.receiptCli.resolvedPath ?? taskRun.receiptCli.originalPath,
          receiptCliPreview: clip(taskRun.receiptCli.text ?? taskRun.receiptCli.preview, 2_000),
        }
      : undefined,
    investigation: {
      objectiveMode: investigation.objectiveMode,
      assessment: investigation.assessment,
      packetContext: investigation.packetContext,
      anomalies: investigation.anomalies.slice(0, 12),
      recommendations: investigation.recommendations.slice(0, 8),
      audit: investigation.audit,
    },
    audit: audit
      ? {
          summary: audit.summary,
          memoryHygiene: audit.memoryHygiene,
          improvements: audit.improvements,
          objective: audit.objectives.find((objective) => objective.objectiveId === objectiveId),
        }
      : undefined,
  };
};

const doctorSystemPrompt = [
  "You are a principal engineer reviewing a Receipt Factory run.",
  "Judge whether the worker received correct memory and context, and whether the final answer satisfied the real user objective.",
  "Bias toward software-engineering rigor: concrete evidence, exact requested output shape, scope control, and actionable next steps.",
  "This can include software development, data analysis, research, architecture, infrastructure, and debugging work.",
  "Use deterministic signals as hard evidence. Use the packet, memory, receipts, and final output to make the semantic judgment.",
  "Do not recommend automatic mutation. Recommend accept, steer, react, requeue, or investigate_more only.",
].join("\n");

const doctorUserPrompt = (evidence: FactoryDoctorEvidence): string => [
  "Review this structured Receipt Factory evidence bundle.",
  "",
  "Required judgment:",
  "- Memory correctness: scope fit, relevance, stale/noisy/polluted memory, durable handoff quality, and whether memory was over-trusted.",
  "- Context correctness: objective, acceptance criteria, output shape, repo path, profile, skills, helper hints, receipts, packet paths, stop condition.",
  "- Final answer quality: exact user request satisfaction, output shape, evidence, principal-engineer conclusion, gaps, and next action.",
  "- For read-only investigation objectives, do not require build/test validation unless the user explicitly requested validation or the worker changed code/config/data. Do not list skipped repo build/test commands as missing requirements for pure source/CLI investigations.",
  "- Evidence-producing commands exclude packet/bootstrap reads such as `.receipt/factory/*.context.md`, context packs, memory scripts, generated CLI surfaces, and skill files. Flag them if the final answer presents them as proof.",
  "",
  "Evidence JSON:",
  JSON.stringify(evidence, null, 2),
].join("\n");

export const runFactoryDoctorReview = async (
  evidence: FactoryDoctorEvidence,
): Promise<FactoryDoctorReview> => {
  const result = await llmStructured({
    system: doctorSystemPrompt,
    user: doctorUserPrompt(evidence),
    schema: DOCTOR_SCHEMA,
    schemaName: "FactoryDoctorReview",
  });
  return result.parsed;
};

const doctorArtifactPaths = (dataDir: string, objectiveId: string | undefined, requestedId?: string) => {
  const safeId = (objectiveId ?? requestedId ?? "unknown").replace(/[^a-zA-Z0-9_.-]+/g, "_");
  const root = objectiveId
    ? path.join(dataDir, "factory", "artifacts", objectiveId)
    : path.join(dataDir, "factory", "artifacts", "doctor", safeId);
  return {
    jsonPath: path.join(root, "doctor.json"),
    textPath: path.join(root, "doctor.md"),
  };
};

export const writeFactoryDoctorArtifacts = async (
  report: Omit<FactoryDoctorReport, "artifactRefs">,
): Promise<FactoryDoctorReport["artifactRefs"]> => {
  const objectiveId = report.evidence.links.objectiveId;
  const paths = doctorArtifactPaths(report.evidence.dataDir, objectiveId, report.evidence.requestedId);
  await fs.mkdir(path.dirname(paths.jsonPath), { recursive: true });
  const withRefs: FactoryDoctorReport = {
    ...report,
    artifactRefs: paths,
  };
  await Promise.all([
    fs.writeFile(paths.jsonPath, JSON.stringify(withRefs, null, 2), "utf-8"),
    fs.writeFile(paths.textPath, renderFactoryDoctorText(withRefs), "utf-8"),
  ]);
  return paths;
};

export const readFactoryDoctorReport = async (
  dataDir: string,
  repoRoot: string,
  requestedId?: string,
): Promise<FactoryDoctorReport> => {
  const evidence = await buildFactoryDoctorEvidence(dataDir, repoRoot, requestedId);
  const review = await runFactoryDoctorReview(evidence);
  const baseReport = {
    kind: "factory.doctor" as const,
    evidence,
    review,
  };
  const artifactRefs = await writeFactoryDoctorArtifacts(baseReport);
  return {
    ...baseReport,
    artifactRefs,
  };
};

const formatList = (items: ReadonlyArray<string>, empty = "none"): ReadonlyArray<string> =>
  items.length > 0 ? items.map((item) => `- ${item}`) : [`- ${empty}`];

export const renderFactoryDoctorText = (report: FactoryDoctorReport, opts: { readonly compact?: boolean } = {}): string => {
  const review = report.review;
  const evidence = report.evidence;
  const lines = [
    "# Factory Doctor",
    "",
    `Target: ${evidence.requestedId ?? evidence.resolved.id}`,
    evidence.links.objectiveId ? `Objective: ${evidence.links.objectiveId}` : undefined,
    evidence.summary.title ? `Title: ${evidence.summary.title}` : undefined,
    `Verdict: ${review.verdict} (${review.confidence} confidence)`,
    "",
    "## Principal Engineer Summary",
    review.principalSummary,
    "",
    "## Memory",
    `Score: ${review.memoryReview.score}`,
    ...formatList(review.memoryReview.findings),
    review.memoryReview.staleOrIrrelevantItems.length ? "Stale/irrelevant:" : undefined,
    ...formatList(review.memoryReview.staleOrIrrelevantItems, "").filter((line) => line !== "- "),
    review.memoryReview.missingMemory.length ? "Missing:" : undefined,
    ...formatList(review.memoryReview.missingMemory, "").filter((line) => line !== "- "),
    `Recommendation: ${review.memoryReview.recommendation}`,
    "",
    "## Context",
    `Score: ${review.contextReview.score}`,
    `Profile fit: ${review.contextReview.profileFit}`,
    ...formatList(review.contextReview.findings),
    review.contextReview.missingContext.length ? "Missing:" : undefined,
    ...formatList(review.contextReview.missingContext, "").filter((line) => line !== "- "),
    `Recommendation: ${review.contextReview.recommendation}`,
    "",
    "## Final Answer",
    `Score: ${review.answerReview.score}`,
    "Satisfied:",
    ...formatList(review.answerReview.satisfiedRequirements),
    "Missing:",
    ...formatList(review.answerReview.missingRequirements),
    "Output shape issues:",
    ...formatList(review.answerReview.outputShapeIssues),
    ...(opts.compact ? [] : [
      "Evidence gaps:",
      ...formatList(review.answerReview.evidenceGaps),
    ]),
    "",
    "## Recommended Action",
    `Action: ${review.recommendedAction.action}`,
    review.recommendedAction.operatorCommand ? `Command: ${review.recommendedAction.operatorCommand}` : undefined,
    review.recommendedAction.suggestedNote ? `Suggested note: ${review.recommendedAction.suggestedNote}` : undefined,
    `Rationale: ${review.recommendedAction.rationale}`,
    ...(opts.compact ? [] : [
      "",
      "## Evidence Signals",
      ...formatList([
        ...evidence.deterministicSignals.memoryScopeIssues,
        ...evidence.deterministicSignals.contextIssues,
        ...evidence.deterministicSignals.profileIssues,
        ...evidence.deterministicSignals.outputShapeSignals,
      ], "none"),
      report.artifactRefs.jsonPath ? `Doctor JSON: ${report.artifactRefs.jsonPath}` : undefined,
      report.artifactRefs.textPath ? `Doctor text: ${report.artifactRefs.textPath}` : undefined,
    ]),
  ].filter((line): line is string => line !== undefined);

  return lines.join("\n");
};
