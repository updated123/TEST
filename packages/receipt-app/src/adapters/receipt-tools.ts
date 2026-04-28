// ============================================================================
// Receipt tools - reusable helpers for SQLite-backed receipt streams
// ============================================================================

export type ReceiptStreamInfo = {
  readonly name: string;
  readonly size: number;
  readonly mtime: number;
};

export type ReceiptRecord = {
  readonly raw: string;
  readonly data?: Record<string, unknown>;
};

type ReceiptBody = Record<string, unknown>;

export type ReceiptViewMode = "graph" | "timeline" | "raw" | "health";

export type ReceiptTimelineGroup = {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly firstSeq: number;
  readonly lastSeq: number;
  readonly firstTs: number;
  readonly lastTs: number;
  readonly summary?: string;
  readonly severity?: "info" | "warning" | "danger";
  readonly records: ReadonlyArray<ReceiptRecord>;
};

export type ReceiptGraphNode = {
  readonly id: string;
  readonly label: string;
  readonly lane: "objective" | "task" | "candidate" | "job" | "run" | "memory" | "other";
  readonly identity?: string;
  readonly count: number;
  readonly firstSeq: number;
  readonly lastSeq: number;
  readonly firstTs: number;
  readonly lastTs: number;
  readonly summary?: string;
  readonly severity?: "info" | "warning" | "danger";
};

export type ReceiptGraphEdge = {
  readonly from: string;
  readonly to: string;
};

export type ReceiptHealthFinding = {
  readonly severity: "info" | "warning" | "danger";
  readonly title: string;
  readonly detail: string;
  readonly count?: number;
  readonly firstSeq?: number;
  readonly lastSeq?: number;
};

export type ReceiptStreamAnalysis = {
  readonly ordered: ReadonlyArray<ReceiptRecord>;
  readonly timelineGroups: ReadonlyArray<ReceiptTimelineGroup>;
  readonly graph: {
    readonly nodes: ReadonlyArray<ReceiptGraphNode>;
    readonly edges: ReadonlyArray<ReceiptGraphEdge>;
  };
  readonly health: {
    readonly findings: ReadonlyArray<ReceiptHealthFinding>;
    readonly eventCounts: ReadonlyArray<{ readonly type: string; readonly count: number }>;
  };
};

export const buildReceiptContext = (records: ReadonlyArray<ReceiptRecord>, maxChars: number): string => {
  let out = "";
  for (const r of records) {
    const line = r.raw.trim();
    if (!line) continue;
    if (out.length + line.length + 1 > maxChars) break;
    out += line + "\n";
  }
  return out.trim();
};

export const buildReceiptTimeline = (
  records: ReadonlyArray<ReceiptRecord>,
  depth: number,
): Array<{ label: string; count: number }> => {
  const level = Math.max(1, Math.min(depth, 3));
  const buckets: Array<{ label: string; count: number }> = [];
  const index = new Map<string, number>();
  for (const r of records) {
    const rawBody = r.data?.body;
    const body = (rawBody && typeof rawBody === "object" && !Array.isArray(rawBody))
      ? rawBody as Record<string, unknown>
      : undefined;
    const type = typeof body?.type === "string" ? body.type : "receipt";
    const prefix = type.split(".")[0] || type;
    const agentId = typeof body?.agentId === "string"
      ? body.agentId
      : typeof body?.agent === "string"
        ? body.agent
        : typeof body?.role === "string"
          ? body.role
          : "";
    let label = "run";
    if (level === 2) label = prefix;
    if (level >= 3) label = agentId ? `${prefix}/${agentId}` : prefix;
    const idx = index.get(label);
    if (idx === undefined) {
      index.set(label, buckets.length);
      buckets.push({ label, count: 1 });
    } else {
      buckets[idx] = { ...buckets[idx], count: buckets[idx].count + 1 };
    }
  }
  return buckets;
};

const asBody = (record: ReceiptRecord): ReceiptBody | undefined => {
  const body = record.data?.body;
  return body && typeof body === "object" && !Array.isArray(body)
    ? body as ReceiptBody
    : undefined;
};

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

const asNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const recordSeq = (record: ReceiptRecord): number =>
  asNumber(record.data?.seq) ?? Number.MAX_SAFE_INTEGER;

const recordTs = (record: ReceiptRecord): number =>
  asNumber(record.data?.ts) ?? 0;

const eventType = (record: ReceiptRecord): string =>
  asString(asBody(record)?.type) ?? "receipt";

const eventSummary = (body: ReceiptBody | undefined, fallback: string): string | undefined => {
  if (!body) return fallback.slice(0, 180);
  const ids = [
    asString(body.objectiveId),
    asString(body.taskId),
    asString(body.candidateId),
    asString(body.jobId),
    asString(body.runId),
  ].filter(Boolean);
  return asString(body.reason)
    ?? asString(body.summary)
    ?? asString(body.note)
    ?? asString(body.status)
    ?? asString(body.title)
    ?? asString(body.content)?.slice(0, 180)
    ?? (ids.length > 0 ? ids.join(" / ") : undefined)
    ?? fallback.slice(0, 180);
};

const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
};

const identityForBody = (body: ReceiptBody | undefined): { lane: ReceiptGraphNode["lane"]; identity?: string } => {
  if (!body) return { lane: "other" };
  const candidateRecord = body.candidate && typeof body.candidate === "object" && !Array.isArray(body.candidate)
    ? body.candidate as ReceiptBody
    : undefined;
  const jobId = asString(body.jobId);
  if (jobId) return { lane: "job", identity: jobId };
  const runId = asString(body.runId);
  if (runId) return { lane: "run", identity: runId };
  const candidateId = asString(body.candidateId) ?? asString(candidateRecord?.candidateId);
  if (candidateId) return { lane: "candidate", identity: candidateId };
  const taskId = asString(body.taskId) ?? asString(candidateRecord?.taskId);
  if (taskId) return { lane: "task", identity: taskId };
  const objectiveId = asString(body.objectiveId);
  if (objectiveId) return { lane: "objective", identity: objectiveId };
  const scope = asString(body.scope);
  if (scope || eventTypeFromBody(body).startsWith("memory.")) return { lane: "memory", identity: scope };
  return { lane: "other" };
};

const eventTypeFromBody = (body: ReceiptBody): string =>
  asString(body.type) ?? "receipt";

const isTransitionType = (type: string): boolean =>
  /(?:created|added|ready|dispatched|produced|reviewed|queued|merging|validated|conflicted|blocked|handoff|released|admitted|completed|failed|canceled|superseded|applied|integrated)$/i.test(type);

const isTelemetryType = (type: string): boolean =>
  type === "job.heartbeat" || type === "job.progress" || type === "memory.accessed" || type === "run.status";

const severityFor = (type: string, count: number): ReceiptGraphNode["severity"] => {
  if (count <= 1) return "info";
  if (type === "objective.slot.released" || type.endsWith(".released") || type.endsWith(".blocked")) return "danger";
  if (isTransitionType(type)) return "warning";
  if (isTelemetryType(type) && count >= 25) return "warning";
  return "info";
};

const timelineKeyFor = (record: ReceiptRecord): string => {
  const body = asBody(record);
  const type = eventType(record);
  const identity = identityForBody(body);
  if (isTransitionType(type)) return `transition:${identity.identity ?? "stream"}:${type}`;
  return `body:${stableStringify(body ?? record.raw)}`;
};

const buildTimelineGroups = (ordered: ReadonlyArray<ReceiptRecord>): ReceiptTimelineGroup[] => {
  const groups: ReceiptTimelineGroup[] = [];
  for (const record of ordered) {
    const body = asBody(record);
    const type = eventType(record);
    const key = timelineKeyFor(record);
    const seq = recordSeq(record);
    const ts = recordTs(record);
    const previous = groups.at(-1);
    if (previous?.key === key) {
      const records = [...previous.records, record];
      groups[groups.length - 1] = {
        ...previous,
        count: records.length,
        lastSeq: seq,
        lastTs: ts,
        severity: severityFor(type, records.length),
        records,
      };
      continue;
    }
    groups.push({
      key,
      label: type,
      count: 1,
      firstSeq: seq,
      lastSeq: seq,
      firstTs: ts,
      lastTs: ts,
      summary: eventSummary(body, record.raw),
      severity: "info",
      records: [record],
    });
  }
  return groups;
};

const buildGraph = (ordered: ReadonlyArray<ReceiptRecord>): ReceiptStreamAnalysis["graph"] => {
  const nodes = new Map<string, ReceiptGraphNode>();
  const seenEdges = new Set<string>();
  const edges: ReceiptGraphEdge[] = [];
  let previousNodeId: string | undefined;

  for (const record of ordered) {
    const body = asBody(record);
    const type = eventType(record);
    const identity = identityForBody(body);
    const nodeId = `${identity.lane}:${identity.identity ?? "stream"}:${type}`;
    const seq = recordSeq(record);
    const ts = recordTs(record);
    const existing = nodes.get(nodeId);
    const count = (existing?.count ?? 0) + 1;
    nodes.set(nodeId, {
      id: nodeId,
      label: type,
      lane: identity.lane,
      identity: identity.identity,
      count,
      firstSeq: existing?.firstSeq ?? seq,
      lastSeq: seq,
      firstTs: existing?.firstTs ?? ts,
      lastTs: ts,
      summary: existing?.summary ?? eventSummary(body, record.raw),
      severity: severityFor(type, count),
    });
    if (previousNodeId && previousNodeId !== nodeId) {
      const edgeKey = `${previousNodeId}->${nodeId}`;
      if (!seenEdges.has(edgeKey)) {
        seenEdges.add(edgeKey);
        edges.push({ from: previousNodeId, to: nodeId });
      }
    }
    previousNodeId = nodeId;
  }

  return { nodes: [...nodes.values()], edges };
};

const buildHealth = (ordered: ReadonlyArray<ReceiptRecord>): ReceiptStreamAnalysis["health"] => {
  const findings: ReceiptHealthFinding[] = [];
  const eventCounts = new Map<string, number>();
  const exactBodies = new Map<string, { type: string; count: number; firstSeq: number; lastSeq: number }>();
  const transitionCounts = new Map<string, { type: string; count: number; firstSeq: number; lastSeq: number }>();
  const terminalSeqs: number[] = [];
  const activeAfterTerminal: ReceiptHealthFinding[] = [];

  for (const record of ordered) {
    const type = eventType(record);
    const seq = recordSeq(record);
    const body = asBody(record);
    eventCounts.set(type, (eventCounts.get(type) ?? 0) + 1);

    const bodyKey = `${type}:${stableStringify(body ?? record.raw)}`;
    const existingBody = exactBodies.get(bodyKey);
    exactBodies.set(bodyKey, existingBody
      ? { ...existingBody, count: existingBody.count + 1, lastSeq: seq }
      : { type, count: 1, firstSeq: seq, lastSeq: seq });

    const identity = identityForBody(body);
    if (isTransitionType(type)) {
      const key = `${identity.identity ?? "stream"}:${type}`;
      const existingTransition = transitionCounts.get(key);
      transitionCounts.set(key, existingTransition
        ? { ...existingTransition, count: existingTransition.count + 1, lastSeq: seq }
        : { type, count: 1, firstSeq: seq, lastSeq: seq });
    }

    const status = asString(body?.status);
    if (status === "completed" || status === "failed" || status === "canceled" || type.endsWith(".completed") || type.endsWith(".failed") || type.endsWith(".canceled")) {
      terminalSeqs.push(seq);
    } else if (terminalSeqs.length > 0 && (status === "running" || type.includes("heartbeat") || type.includes("progress") || type.endsWith(".started"))) {
      activeAfterTerminal.push({
        severity: "warning",
        title: "Active receipt after terminal state",
        detail: `${type} appears after a terminal receipt in the same stream.`,
        firstSeq: terminalSeqs[0],
        lastSeq: seq,
      });
    }
  }

  for (const duplicate of exactBodies.values()) {
    if (duplicate.count <= 1) continue;
    findings.push({
      severity: isTelemetryType(duplicate.type) ? "info" : "warning",
      title: `Exact duplicate ${duplicate.type}`,
      detail: `Same event body appears ${duplicate.count} times in this stream.`,
      count: duplicate.count,
      firstSeq: duplicate.firstSeq,
      lastSeq: duplicate.lastSeq,
    });
  }

  for (const duplicate of transitionCounts.values()) {
    if (duplicate.count <= 1) continue;
    findings.push({
      severity: severityFor(duplicate.type, duplicate.count) === "danger" ? "danger" : "warning",
      title: `Repeated transition ${duplicate.type}`,
      detail: `Transition-class receipt appears ${duplicate.count} times. This is usually worth auditing unless the transition is intentionally repeatable.`,
      count: duplicate.count,
      firstSeq: duplicate.firstSeq,
      lastSeq: duplicate.lastSeq,
    });
  }

  for (const [type, count] of eventCounts) {
    if (isTelemetryType(type) && count >= 25) {
      findings.push({
        severity: "info",
        title: `Telemetry flood ${type}`,
        detail: `${type} appears ${count} times. This may be expected append-only runtime telemetry, but it should be grouped in audit views.`,
        count,
      });
    }
  }

  findings.push(...activeAfterTerminal.slice(0, 10));

  return {
    findings: findings.sort((left, right) => {
      const rank = { danger: 0, warning: 1, info: 2 } as const;
      return rank[left.severity] - rank[right.severity] || (right.count ?? 0) - (left.count ?? 0);
    }),
    eventCounts: [...eventCounts.entries()]
      .map(([type, count]) => ({ type, count }))
      .sort((left, right) => right.count - left.count || left.type.localeCompare(right.type)),
  };
};

export const analyzeReceiptStream = (
  records: ReadonlyArray<ReceiptRecord>,
): ReceiptStreamAnalysis => {
  const ordered = [...records].sort((left, right) => recordSeq(left) - recordSeq(right));
  return {
    ordered,
    timelineGroups: buildTimelineGroups(ordered),
    graph: buildGraph(ordered),
    health: buildHealth(ordered),
  };
};
