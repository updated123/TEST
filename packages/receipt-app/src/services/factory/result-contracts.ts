import type { GraphRef } from "@receipt/core/graph";
import { trimmedString } from "../../framework/http";
import type {
  FactoryCheckResult,
  FactoryExecutionScriptRun,
  FactoryEvidenceRecord,
  FactoryInvestigationReport,
  FactoryTaskAlignmentRecord,
  FactoryTaskCompletionRecord,
  FactoryTaskPresentationRecord,
} from "../../modules/factory";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const clipText = (value: string | undefined, max = 280): string | undefined => {
  if (!value) return undefined;
  const trimmed = trimmedString(value);
  if (!trimmed) return undefined;
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}...` : trimmed;
};

const asReadonlyStringArray = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
    : [];

const normalizeEvidencePrimitive = (
  value: unknown,
): string | number | boolean | null | undefined => {
  if (typeof value === "string") return clipText(value, 600);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value) || isRecord(value)) return clipText(JSON.stringify(value), 600);
  return undefined;
};

const normalizeEvidenceRecordMap = (
  value: unknown,
): Record<string, string | number | boolean | null> => {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entryValue]) => {
      const clippedKey = clipText(key, 140);
      const normalizedValue = normalizeEvidencePrimitive(entryValue);
      return clippedKey && normalizedValue !== undefined ? [[clippedKey, normalizedValue] as const] : [];
    }),
  );
};

const renderSection = (
  title: string,
  lines: ReadonlyArray<string>,
  bulletize: boolean,
): string =>
  [
    title,
    ...lines.map((line) => bulletize ? `- ${line}` : line),
  ].join("\n");

const renderOptionalSection = (
  title: string,
  lines: ReadonlyArray<string | undefined>,
  bulletize: boolean,
): string | undefined => {
  const normalized = lines
    .map((line) => trimmedString(line))
    .filter((line): line is string => Boolean(line));
  if (normalized.length === 0) return undefined;
  return renderSection(title, normalized, bulletize);
};

const sameNormalizedText = (left: string | undefined, right: string | undefined): boolean => {
  const normalizedLeft = trimmedString(left)?.replace(/\s+/g, " ");
  const normalizedRight = trimmedString(right)?.replace(/\s+/g, " ");
  return Boolean(normalizedLeft && normalizedRight && normalizedLeft === normalizedRight);
};

const artifactLines = (
  artifactRefs: ReadonlyArray<Readonly<Record<string, GraphRef>>>,
): ReadonlyArray<string> => {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const refs of artifactRefs) {
    for (const ref of Object.values(refs)) {
      if (!ref?.ref) continue;
      const key = `${ref.kind}:${ref.ref}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(`${ref.label ?? ref.kind}: ${ref.ref}`);
    }
  }
  return lines;
};

export const FACTORY_TASK_ARTIFACT_SCHEMA = {
  type: "object",
  properties: {
    label: { type: "string" },
    path: { type: ["string", "null"] },
    summary: { type: ["string", "null"] },
  },
  required: ["label", "path", "summary"],
  additionalProperties: false,
} as const;

export const FACTORY_TASK_SCRIPT_RUN_SCHEMA = {
  type: "object",
  properties: {
    command: { type: "string" },
    summary: { type: ["string", "null"] },
    status: { type: ["string", "null"], enum: ["ok", "warning", "error", null] },
  },
  required: ["command", "summary", "status"],
  additionalProperties: false,
} as const;

export const FACTORY_TASK_PRESENTATION_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["inline", "artifacts", "investigation_report", "generic"] },
    inlineBody: { type: ["string", "null"] },
    primaryArtifactLabels: {
      type: ["array", "null"],
      items: { type: "string" },
    },
    renderHint: { type: "string", enum: ["table", "report", "list", "generic"] },
  },
  required: ["kind", "inlineBody", "primaryArtifactLabels", "renderHint"],
  additionalProperties: false,
} as const;

export const FACTORY_TASK_COMPLETION_SCHEMA = {
  type: "object",
  properties: {
    changed: {
      type: "array",
      items: { type: "string" },
    },
    proof: {
      type: "array",
      items: { type: "string" },
    },
    remaining: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["changed", "proof", "remaining"],
  additionalProperties: false,
} as const;

export const FACTORY_TASK_ALIGNMENT_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["aligned", "uncertain", "drifted"] },
    satisfied: {
      type: "array",
      items: { type: "string" },
    },
    missing: {
      type: "array",
      items: { type: "string" },
    },
    outOfScope: {
      type: "array",
      items: { type: "string" },
    },
    rationale: { type: "string" },
  },
  required: ["verdict", "satisfied", "missing", "outOfScope", "rationale"],
  additionalProperties: false,
} as const;

export const FACTORY_EVIDENCE_RECORD_VALUE_SCHEMA = {
  type: ["string", "number", "boolean", "null"],
} as const;

export const FACTORY_EVIDENCE_RECORD_MAP_SCHEMA = {
  type: "object",
  additionalProperties: FACTORY_EVIDENCE_RECORD_VALUE_SCHEMA,
} as const;

export const FACTORY_TASK_RESULT_SCHEMA = {
  type: "object",
  properties: {
    outcome: { type: "string", enum: ["approved", "changes_requested", "blocked", "partial"] },
    summary: { type: "string" },
    handoff: { type: ["string", "null"] },
    presentation: FACTORY_TASK_PRESENTATION_SCHEMA,
    artifacts: {
      type: "array",
      items: FACTORY_TASK_ARTIFACT_SCHEMA,
    },
    scriptsRun: {
      type: "array",
      items: FACTORY_TASK_SCRIPT_RUN_SCHEMA,
    },
    completion: FACTORY_TASK_COMPLETION_SCHEMA,
    alignment: FACTORY_TASK_ALIGNMENT_SCHEMA,
    nextAction: { type: ["string", "null"] },
  },
  required: ["outcome", "summary", "handoff", "presentation", "artifacts", "scriptsRun", "completion", "alignment", "nextAction"],
  additionalProperties: false,
} as const;

export const FACTORY_PUBLISH_RESULT_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string" },
    handoff: { type: "string" },
    prUrl: { type: "string" },
    prNumber: { type: ["number", "null"] },
    headRefName: { type: ["string", "null"] },
    baseRefName: { type: ["string", "null"] },
  },
  required: ["summary", "handoff", "prUrl", "prNumber", "headRefName", "baseRefName"],
  additionalProperties: false,
} as const;

export const FACTORY_INVESTIGATION_FINDING_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    summary: { type: "string" },
    confidence: { type: "string", enum: ["confirmed", "inferred", "uncertain"] },
    evidenceRefLabels: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["title", "summary", "confidence", "evidenceRefLabels"],
  additionalProperties: false,
} as const;

export const FACTORY_INVESTIGATION_REPORT_SCHEMA = {
  type: "object",
  properties: {
    conclusion: { type: "string" },
    evidence: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          summary: { type: "string" },
          detail: { type: ["string", "null"] },
        },
        required: ["title", "summary", "detail"],
        additionalProperties: false,
      },
    },
    evidenceRecords: {
      type: ["array", "null"],
      items: {
        type: "object",
        properties: {
          objective_id: { type: "string" },
          task_id: { type: "string" },
          timestamp: { type: "number" },
          tool_name: { type: "string" },
          command_or_api: { type: "string" },
          inputs: FACTORY_EVIDENCE_RECORD_MAP_SCHEMA,
          outputs: FACTORY_EVIDENCE_RECORD_MAP_SCHEMA,
          summary_metrics: FACTORY_EVIDENCE_RECORD_MAP_SCHEMA,
        },
        required: ["objective_id", "task_id", "timestamp", "tool_name", "command_or_api", "inputs", "outputs", "summary_metrics"],
        additionalProperties: false,
      },
    },
    scriptsRun: {
      type: ["array", "null"],
      items: FACTORY_TASK_SCRIPT_RUN_SCHEMA,
    },
    disagreements: {
      type: "array",
      items: { type: "string" },
    },
    nextSteps: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: ["conclusion", "evidence", "evidenceRecords", "scriptsRun", "disagreements", "nextSteps"],
  additionalProperties: false,
} as const;

export const FACTORY_INVESTIGATION_TASK_RESULT_SCHEMA = {
  type: "object",
  properties: {
    status: { type: "string", enum: ["answered", "partial", "blocked"] },
    conclusion: { type: "string" },
    answer: { type: ["string", "null"] },
    findings: {
      type: "array",
      items: FACTORY_INVESTIGATION_FINDING_SCHEMA,
    },
    scriptsRun: {
      type: ["array", "null"],
      items: FACTORY_TASK_SCRIPT_RUN_SCHEMA,
    },
    uncertainties: {
      type: "array",
      items: { type: "string" },
    },
    nextAction: FACTORY_TASK_RESULT_SCHEMA.properties.nextAction,
  },
  required: ["status", "conclusion", "answer", "findings", "scriptsRun", "uncertainties", "nextAction"],
  additionalProperties: false,
} as const;

export type FactoryInvestigationSemanticFinding = {
  readonly title: string;
  readonly summary: string;
  readonly confidence: "confirmed" | "inferred" | "uncertain";
  readonly evidenceRefLabels: ReadonlyArray<string>;
};

export type FactoryInvestigationSemanticResult = {
  readonly status: "answered" | "partial" | "blocked";
  readonly conclusion: string;
  readonly answer?: string;
  readonly findings: ReadonlyArray<FactoryInvestigationSemanticFinding>;
  readonly uncertainties: ReadonlyArray<string>;
  readonly nextAction?: string;
};

const hasUnclosedInlineQuote = (value: string): boolean => {
  const count = (needle: string): number => [...value].filter((char) => char === needle).length;
  return count("`") % 2 === 1 || count("\"") % 2 === 1;
};

const normalizeInvestigationFindingSummary = (
  value: unknown,
  conclusion: string,
): string => {
  const summary = trimmedString(typeof value === "string" ? value : undefined);
  if (!summary) return conclusion;
  const looksCutOff = hasUnclosedInlineQuote(summary)
    || /\b(?:found|reports?|is|are|equals?|contains?)\s+[`"']?\s*$/i.test(summary);
  return looksCutOff ? conclusion : summary;
};

const normalizeArtifactLabels = (value: unknown): ReadonlyArray<string> => asReadonlyStringArray(value);

const looksLikeMarkdownTable = (value: string | undefined): boolean => {
  const trimmed = trimmedString(value);
  if (!trimmed) return false;
  const lines = trimmed.split(/\r?\n/);
  for (let index = 0; index < lines.length - 1; index += 1) {
    const header = lines[index]?.trim() ?? "";
    const separator = lines[index + 1]?.trim() ?? "";
    if (!header.includes("|")) continue;
    if (!/^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(separator)) continue;
    return true;
  }
  return false;
};

const looksLikeTabularArtifact = (artifact: {
  readonly label: string;
  readonly path: string | null | undefined;
  readonly summary: string | null | undefined;
}): boolean => {
  const pathText = clipText(artifact.path ?? undefined, 240)?.toLowerCase();
  const label = artifact.label.toLowerCase();
  const summary = clipText(artifact.summary ?? undefined, 240)?.toLowerCase();
  return Boolean(
    (pathText && /\.(md|markdown|csv|tsv)$/i.test(pathText))
    || label.includes("markdown")
    || label.includes("table")
    || summary?.includes("table")
    || summary?.includes("markdown"),
  );
};

export const normalizeTaskPresentationRecord = (input: {
  readonly value: unknown;
  readonly handoff?: string;
  readonly summary: string;
  readonly workerArtifacts?: ReadonlyArray<{
    readonly label: string;
    readonly path: string | null | undefined;
    readonly summary: string | null | undefined;
  }>;
  readonly report?: FactoryInvestigationReport;
}): FactoryTaskPresentationRecord => {
  const record = isRecord(input.value) ? input.value : undefined;
  const handoff = trimmedString(input.handoff);
  const tabularArtifacts = (input.workerArtifacts ?? []).filter((artifact) => looksLikeTabularArtifact(artifact));
  const orderedArtifactLabels = [
    ...tabularArtifacts.map((artifact) => artifact.label),
    ...(input.workerArtifacts ?? [])
      .map((artifact) => artifact.label)
      .filter((label) => !tabularArtifacts.some((artifact) => artifact.label === label)),
  ];
  const inferredRenderHint = looksLikeMarkdownTable(handoff)
    ? "table"
    : tabularArtifacts.length > 0
      ? "table"
    : input.report
      ? "report"
      : "generic";
  if (record) {
    const kind = record.kind === "inline"
      || record.kind === "artifacts"
      || record.kind === "investigation_report"
      || record.kind === "generic"
      ? record.kind
      : undefined;
    if (kind) {
      const explicitRenderHint = record.renderHint === "table"
        || record.renderHint === "report"
        || record.renderHint === "list"
        || record.renderHint === "generic"
        ? record.renderHint
        : undefined;
      const renderHint = inferredRenderHint === "table"
        ? "table"
        : explicitRenderHint ?? inferredRenderHint;
      const inlineBody = trimmedString(typeof record.inlineBody === "string" ? record.inlineBody : undefined);
      const primaryArtifactLabels = inferredRenderHint === "table" && orderedArtifactLabels.length > 0
        ? orderedArtifactLabels
        : normalizeArtifactLabels(record.primaryArtifactLabels);
      return {
        kind,
        renderHint,
        ...(inlineBody ? { inlineBody } : {}),
        ...(primaryArtifactLabels.length > 0 ? { primaryArtifactLabels } : {}),
      };
    }
  }
  if (input.report) {
    return {
      kind: "investigation_report",
      renderHint: inferredRenderHint,
      ...(handoff ? { inlineBody: handoff } : {}),
      ...(orderedArtifactLabels.length > 0
        ? { primaryArtifactLabels: orderedArtifactLabels }
        : {}),
    };
  }
  if (handoff) {
    return {
      kind: "inline",
      renderHint: inferredRenderHint,
      inlineBody: handoff,
    };
  }
  if ((input.workerArtifacts?.length ?? 0) > 0) {
    return {
      kind: "artifacts",
      renderHint: "generic",
      primaryArtifactLabels: orderedArtifactLabels,
    };
  }
  return {
    kind: "generic",
    renderHint: "generic",
    inlineBody: input.summary,
  };
};

export const normalizeExecutionScriptsRun = (
  value: unknown,
): ReadonlyArray<FactoryExecutionScriptRun> =>
  Array.isArray(value)
    ? value
      .filter((item): item is Record<string, unknown> => isRecord(item))
      .flatMap((item) => {
        const command = trimmedString(typeof item.command === "string" ? item.command : undefined);
        if (!command) return [];
        return [{
          command,
          summary: clipText(typeof item.summary === "string" ? item.summary : undefined, 280),
          status: item.status === "ok" || item.status === "warning" || item.status === "error"
            ? item.status
            : undefined,
        } satisfies FactoryExecutionScriptRun];
      })
    : [];

export const normalizeTaskCompletionRecord = (
  value: unknown,
  fallback?: FactoryTaskCompletionRecord,
): FactoryTaskCompletionRecord => {
  const record = isRecord(value) ? value : {};
  const changed = asReadonlyStringArray(record.changed).map((item) => clipText(item, 280) ?? item);
  const proof = asReadonlyStringArray(record.proof).map((item) => clipText(item, 280) ?? item);
  const remaining = asReadonlyStringArray(record.remaining).map((item) => clipText(item, 280) ?? item);
  return {
    changed: changed.length > 0 ? changed : (fallback?.changed ?? []),
    proof: proof.length > 0 ? proof : (fallback?.proof ?? []),
    remaining: remaining.length > 0 ? remaining : (fallback?.remaining ?? []),
  };
};

export const normalizeTaskAlignmentRecord = (
  value: unknown,
  fallback?: FactoryTaskAlignmentRecord,
): FactoryTaskAlignmentRecord => {
  const record = isRecord(value) ? value : {};
  const verdict = record.verdict === "uncertain" || record.verdict === "drifted"
    ? record.verdict
    : record.verdict === "aligned"
      ? "aligned"
      : (fallback?.verdict ?? "aligned");
  const satisfied = asReadonlyStringArray(record.satisfied).map((item) => clipText(item, 280) ?? item);
  const missing = asReadonlyStringArray(record.missing).map((item) => clipText(item, 280) ?? item);
  const outOfScope = asReadonlyStringArray(record.outOfScope).map((item) => clipText(item, 280) ?? item);
  return {
    verdict,
    satisfied: satisfied.length > 0 ? satisfied : (fallback?.satisfied ?? []),
    missing: missing.length > 0 ? missing : (fallback?.missing ?? []),
    outOfScope: outOfScope.length > 0 ? outOfScope : (fallback?.outOfScope ?? []),
    rationale: clipText(typeof record.rationale === "string" ? record.rationale : undefined, 500)
      ?? fallback?.rationale
      ?? "Alignment was not explicitly reported.",
  };
};

export const normalizeInvestigationReport = (
  value: unknown,
  summary: string,
): FactoryInvestigationReport => {
  const record = isRecord(value) ? value : {};
  const evidence = Array.isArray(record.evidence)
    ? record.evidence
      .filter((item): item is Record<string, unknown> => isRecord(item))
      .map((item) => ({
        title: trimmedString(typeof item.title === "string" ? item.title : undefined) ?? "Evidence",
        summary: trimmedString(typeof item.summary === "string" ? item.summary : undefined) ?? "Evidence captured.",
        detail: trimmedString(typeof item.detail === "string" ? item.detail : undefined),
      }))
    : [];
  const evidenceRecords: ReadonlyArray<FactoryEvidenceRecord> = Array.isArray(record.evidenceRecords)
    ? record.evidenceRecords
      .filter((item): item is Record<string, unknown> => isRecord(item))
      .flatMap((item) => {
        const objective_id = clipText(typeof item.objective_id === "string" ? item.objective_id : undefined, 140);
        const task_id = clipText(typeof item.task_id === "string" ? item.task_id : undefined, 140);
        const timestamp = typeof item.timestamp === "number" ? item.timestamp : undefined;
        const tool_name = clipText(typeof item.tool_name === "string" ? item.tool_name : undefined, 140);
        const command_or_api = trimmedString(typeof item.command_or_api === "string" ? item.command_or_api : undefined);
        if (
          !objective_id
          || !task_id
          || timestamp === undefined
          || !tool_name
          || !command_or_api
          || !isRecord(item.inputs)
          || !isRecord(item.outputs)
          || !isRecord(item.summary_metrics)
        ) return [];
        return [{
          objective_id,
          task_id,
          timestamp,
          tool_name,
          command_or_api,
          inputs: normalizeEvidenceRecordMap(item.inputs),
          outputs: normalizeEvidenceRecordMap(item.outputs),
          summary_metrics: normalizeEvidenceRecordMap(item.summary_metrics),
        }];
      })
    : [];
  const scriptsRun = normalizeExecutionScriptsRun(record.scriptsRun);
  return {
    conclusion: trimmedString(typeof record.conclusion === "string" ? record.conclusion : undefined) ?? summary,
    evidence,
    ...(evidenceRecords.length > 0 ? { evidenceRecords } : {}),
    scriptsRun,
    disagreements: asReadonlyStringArray(record.disagreements),
    nextSteps: asReadonlyStringArray(record.nextSteps),
  };
};

export const normalizeInvestigationSemanticResult = (
  value: unknown,
): FactoryInvestigationSemanticResult | undefined => {
  const record = isRecord(value) ? value : undefined;
  if (!record) return undefined;
  const status = record.status === "answered" || record.status === "partial" || record.status === "blocked"
    ? record.status
    : undefined;
  const conclusion = trimmedString(typeof record.conclusion === "string" ? record.conclusion : undefined);
  if (!status || !conclusion) return undefined;
  const findings = Array.isArray(record.findings)
    ? record.findings
      .filter((item): item is Record<string, unknown> => isRecord(item))
      .map((item) => ({
        title: trimmedString(typeof item.title === "string" ? item.title : undefined) ?? "Finding",
        summary: normalizeInvestigationFindingSummary(item.summary, conclusion),
        confidence: item.confidence === "inferred" || item.confidence === "uncertain"
          ? item.confidence
          : "confirmed",
        evidenceRefLabels: asReadonlyStringArray(item.evidenceRefLabels)
          .map((label) => trimmedString(label) ?? label),
      } satisfies FactoryInvestigationSemanticFinding))
    : [];
  const uncertainties = asReadonlyStringArray(record.uncertainties);
  return {
    status,
    conclusion,
    ...(trimmedString(typeof record.answer === "string" ? record.answer : undefined)
      ? { answer: trimmedString(typeof record.answer === "string" ? record.answer : undefined) }
      : {}),
    findings,
    uncertainties,
    ...(trimmedString(typeof record.nextAction === "string" ? record.nextAction : undefined)
      ? { nextAction: trimmedString(typeof record.nextAction === "string" ? record.nextAction : undefined) }
      : {}),
  };
};

export const buildDefaultTaskCompletion = (input: {
  readonly summary: string;
  readonly workerArtifacts?: ReadonlyArray<{
    readonly label: string;
    readonly path: string | null | undefined;
    readonly summary: string | null | undefined;
  }>;
  readonly scriptsRun?: ReadonlyArray<FactoryExecutionScriptRun>;
  readonly report?: FactoryInvestigationReport;
  readonly checkResults?: ReadonlyArray<FactoryCheckResult>;
}): FactoryTaskCompletionRecord => {
  const changed = (input.workerArtifacts ?? [])
    .map((item) => item.summary ?? item.path ?? item.label)
    .map((item) => clipText(item ?? undefined, 280))
    .filter((item): item is string => Boolean(item));
  const scriptProof = (input.scriptsRun ?? [])
    .map((item) => clipText(item.summary ?? item.command, 280))
    .filter((item): item is string => Boolean(item));
  const reportProof = input.report
    ? input.report.evidence
      .map((item) => clipText(item.summary ?? item.title, 280))
      .filter((item): item is string => Boolean(item))
    : [];
  const validationProof = (input.checkResults ?? [])
    .map((item) => clipText(`${item.command} exited ${String(item.exitCode ?? 0)}`, 280))
    .filter((item): item is string => Boolean(item));
  return {
    changed: changed.length > 0 ? changed : [input.summary],
    proof: [...new Set([...scriptProof, ...reportProof, ...validationProof])],
    remaining: [],
  };
};

export const renderDeliveryResultText = (input: {
  readonly summary: string;
  readonly handoff: string;
  readonly scriptsRun: ReadonlyArray<FactoryExecutionScriptRun>;
  readonly completion?: FactoryTaskCompletionRecord;
  readonly alignment?: FactoryTaskAlignmentRecord;
}): string =>
  [
    renderOptionalSection("Summary", [input.summary || input.handoff], false),
    sameNormalizedText(input.handoff, input.summary)
      ? undefined
      : renderOptionalSection("Handoff", [input.handoff], false),
    input.scriptsRun.length
      ? renderSection(
      "Scripts Run",
        input.scriptsRun.map((item) =>
            `${item.status ?? "ok"}: ${item.command}${item.summary ? ` | ${item.summary}` : ""}`),
        true,
      )
      : undefined,
    renderOptionalSection(
      "Changed",
      input.completion?.changed ?? [],
      true,
    ),
    renderOptionalSection(
      "Proof",
      input.completion?.proof ?? [],
      true,
    ),
    renderOptionalSection(
      "Remaining",
      input.completion?.remaining ?? [],
      true,
    ),
    input.alignment
      ? renderOptionalSection(
      "Alignment",
      [
        `Verdict: ${input.alignment?.verdict ?? "aligned"}`,
        ...(input.alignment?.satisfied.length
          ? [`Satisfied: ${input.alignment.satisfied.join(" | ")}`]
          : []),
        ...(input.alignment?.missing.length
          ? [`Missing: ${input.alignment.missing.join(" | ")}`]
          : []),
        ...(input.alignment?.outOfScope.length
          ? [`Out of scope: ${input.alignment.outOfScope.join(" | ")}`]
          : []),
        input.alignment?.rationale ?? "No explicit alignment rationale recorded.",
      ],
      false,
      )
      : undefined,
  ].filter((section): section is string => Boolean(section)).join("\n\n");

export const renderWorkerHandoffText = (input: {
  readonly summary: string;
  readonly handoff: string;
  readonly details?: ReadonlyArray<string>;
}): string =>
  [
    renderSection("Summary", [input.summary || "No summary recorded."], false),
    renderSection("Handoff", [input.handoff || input.summary || "No handoff recorded."], false),
    ...(input.details?.length
      ? [renderSection("Details", input.details, true)]
      : []),
  ].join("\n\n");

export const renderInvestigationReportText = (
  summary: string,
  report: FactoryInvestigationReport,
  completion?: FactoryTaskCompletionRecord,
  artifactRefs: ReadonlyArray<Readonly<Record<string, GraphRef>>> = [],
  handoff?: string,
): string =>
  [
    renderOptionalSection("Summary", [report.conclusion || summary || handoff], false),
    sameNormalizedText(handoff, report.conclusion || summary)
      ? undefined
      : renderOptionalSection("Handoff", [handoff], false),
    renderOptionalSection("Changed", completion?.changed ?? [], true),
    report.evidence.length
      ? renderSection(
      "Evidence",
        report.evidence.map((item) =>
          `${item.title}: ${item.summary}${item.detail ? ` | ${item.detail}` : ""}`),
        true,
      )
      : undefined,
    renderOptionalSection("Proof", completion?.proof ?? [], true),
    renderOptionalSection("Disagreements", report.disagreements, true),
    report.scriptsRun.length
      ? renderSection(
      "Scripts Run",
        report.scriptsRun.map((item) =>
          `${item.status ?? "ok"}: ${item.command}${item.summary ? ` | ${item.summary}` : ""}`),
        true,
      )
      : undefined,
    artifactLines(artifactRefs).length
      ? renderSection(
      "Artifacts",
        artifactLines(artifactRefs),
        true,
      )
      : undefined,
    renderOptionalSection("Next Steps", report.nextSteps, true),
    renderOptionalSection("Remaining", completion?.remaining ?? [], true),
  ].filter((section): section is string => Boolean(section)).join("\n\n");
