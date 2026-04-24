// ============================================================================
// Receipt Browser UI — browse SQLite-backed receipt streams
// ============================================================================

import type {
  ReceiptGraphNode,
  ReceiptHealthFinding,
  ReceiptRecord,
  ReceiptStreamAnalysis,
  ReceiptStreamInfo,
  ReceiptTimelineGroup,
  ReceiptViewMode,
} from "../adapters/receipt-tools";
import {
  esc,
  liveIslandAttrs,
  sseConnectAttrs,
  softPanelClass,
  sectionLabelClass,
  CSS_VERSION,
} from "./ui";

const receiptFoldsRefreshOn = [
  { kind: "load" },
  { event: "receipt-refresh", throttleMs: 800 },
] as const;

const receiptRecordsRefreshOn = [
  { kind: "load" },
  { event: "receipt-refresh", throttleMs: 900 },
] as const;

const formatReceiptCount = (n: number): string =>
  `${n.toLocaleString()} receipt${n === 1 ? "" : "s"}`;

const formatTime = (ts: number): string => new Date(ts).toLocaleString();

const truncateText = (text: string, max = 160): string => {
  if (text.length <= max) return text;
  return text.slice(0, max - 1).trimEnd() + "\u2026";
};

const receiptType = (r: ReceiptRecord): string => {
  const body = r.data?.body;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const b = body as Record<string, unknown>;
    if (typeof b.type === "string") return b.type;
  }
  return "raw";
};

const receiptHash = (r: ReceiptRecord): string | undefined => {
  if (typeof r.data?.hash === "string") return r.data.hash;
  return undefined;
};

const receiptTs = (r: ReceiptRecord): string | undefined => {
  const ts = r.data?.ts;
  if (typeof ts === "number") return new Date(ts).toLocaleString();
  if (typeof ts === "string") return ts;
  return undefined;
};

const receiptSummary = (r: ReceiptRecord): string => {
  const body = r.data?.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return truncateText(r.raw, 200);
  const b = body as Record<string, unknown>;
  if (typeof b.message === "string") return truncateText(b.message, 200);
  if (typeof b.problem === "string") return truncateText(b.problem, 200);
  if (typeof b.note === "string") return truncateText(b.note, 200);
  if (typeof b.content === "string") return truncateText(b.content, 200);
  if (typeof b.status === "string") return b.status;
  return truncateText(r.raw, 200);
};

const chipClass = "inline-flex items-center  border border-border bg-secondary px-2 py-1 text-[10px] text-muted-foreground no-underline transition hover:bg-accent";
const chipActiveClass = "border-info/40 bg-info/10 text-info";
const chipLabelClass = "border-transparent bg-transparent text-muted-foreground font-semibold hover:bg-transparent";

const chip = (label: string, href: string, active: boolean): string =>
  `<a class="${chipClass} ${active ? chipActiveClass : ""}" href="${esc(href)}">${esc(label)}</a>`;

const chipLabel = (label: string): string =>
  `<span class="${chipClass} ${chipLabelClass}">${esc(label)}</span>`;

const receiptHref = (opts: {
  readonly selected?: string;
  readonly order: "asc" | "desc";
  readonly limit: number;
  readonly depth: number;
  readonly view: ReceiptViewMode;
}): string =>
  `/receipt?file=${encodeURIComponent(opts.selected ?? "")}&order=${opts.order}&limit=${opts.limit}&depth=${opts.depth}&view=${opts.view}`;

const objectiveIdFromStreamName = (stream: string): string | undefined => {
  const match = stream.match(/^factory\/objectives\/([^/]+)$/);
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
};

const objectiveHref = (objectiveId: string): string =>
  `/factory?objective=${encodeURIComponent(objectiveId)}`;

const objectiveIdFromAnyStreamName = (stream: string): string | undefined =>
  objectiveIdFromStreamName(stream)
    ?? stream.match(/(?:^|\/)memory\/factory\/(?:audits\/)?objectives\/([^/]+)/)?.[1]
    ?? stream.match(/(?:^|[/_])(objective_m[A-Za-z0-9]+_[A-Za-z0-9]+)/)?.[1];

const runIdFromStreamName = (stream: string): string | undefined =>
  stream.match(/\/runs\/([^/]+)$/)?.[1];

const jobIdFromStreamName = (stream: string): string | undefined =>
  stream.match(/^jobs\/([^/]+)$/)?.[1];

type ReceiptStreamGroup = {
  readonly key: string;
  readonly kind: "objective" | "run" | "job" | "memory" | "other";
  readonly label: string;
  readonly id?: string;
  readonly objectiveId?: string;
  readonly streams: ReceiptStreamInfo[];
  size: number;
  mtime: number;
  selected: boolean;
};

const streamGroupFor = (stream: ReceiptStreamInfo): Omit<ReceiptStreamGroup, "streams" | "size" | "mtime" | "selected"> => {
  const objectiveId = objectiveIdFromAnyStreamName(stream.name);
  if (objectiveId) {
    return {
      key: `objective:${objectiveId}`,
      kind: "objective",
      label: "Objective",
      id: objectiveId,
      objectiveId,
    };
  }
  const runId = runIdFromStreamName(stream.name);
  if (runId) return { key: `run:${runId}`, kind: "run", label: "Run", id: runId };
  const jobId = jobIdFromStreamName(stream.name);
  if (jobId) return { key: `job:${jobId}`, kind: "job", label: "Job", id: jobId };
  if (stream.name.startsWith("memory/")) return { key: "memory", kind: "memory", label: "Memory" };
  const root = stream.name.split("/")[0] || "other";
  return { key: `other:${root}`, kind: "other", label: root };
};

const groupReceiptStreams = (files: ReadonlyArray<ReceiptStreamInfo>, selected?: string): ReceiptStreamGroup[] => {
  const groups = new Map<string, ReceiptStreamGroup>();
  for (const file of files) {
    const basis = streamGroupFor(file);
    const existing = groups.get(basis.key);
    if (existing) {
      existing.streams.push(file);
      existing.size += file.size;
      existing.mtime = Math.max(existing.mtime, file.mtime);
      existing.selected ||= file.name === selected;
      continue;
    }
    groups.set(basis.key, {
      ...basis,
      streams: [file],
      size: file.size,
      mtime: file.mtime,
      selected: file.name === selected,
    });
  }
  return [...groups.values()].sort((a, b) => {
    if (a.selected !== b.selected) return a.selected ? -1 : 1;
    return b.mtime - a.mtime || a.key.localeCompare(b.key);
  });
};

const streamChildLabel = (stream: string, group: ReceiptStreamGroup): string => {
  if (group.kind === "objective" && stream === `factory/objectives/${group.id}`) return "objective receipt stream";
  if (group.kind === "objective" && stream.startsWith(`memory/factory/objectives/${group.id}/`)) {
    return `memory/${stream.slice(`memory/factory/objectives/${group.id}/`.length)}`;
  }
  if (group.kind === "objective" && stream === `memory/factory/objectives/${group.id}`) return "objective memory";
  if (group.kind === "objective" && stream.startsWith(`memory/factory/audits/objectives/${group.id}`)) return "objective audit";
  const runId = runIdFromStreamName(stream);
  if (runId) return `run/${runId}`;
  const jobId = jobIdFromStreamName(stream);
  if (jobId) return `job/${jobId}`;
  return stream;
};

const viewTabs = (opts: {
  readonly selected?: string;
  readonly order: "asc" | "desc";
  readonly limit: number;
  readonly depth: number;
  readonly view: ReceiptViewMode;
}): string => {
  const views: ReadonlyArray<{ readonly view: ReceiptViewMode; readonly label: string }> = [
    { view: "graph", label: "Graph" },
    { view: "timeline", label: "Timeline" },
    { view: "raw", label: "Raw" },
    { view: "health", label: "Health" },
  ];
  return views.map((entry) =>
    chip(entry.label, receiptHref({ ...opts, view: entry.view }), opts.view === entry.view)
  ).join("");
};

export const receiptShell = (opts: {
  readonly selected?: string;
  readonly limit: number;
  readonly order: "asc" | "desc";
  readonly depth: number;
  readonly view: ReceiptViewMode;
  readonly initialFoldsHtml?: string;
  readonly initialViewHtml?: string;
}): string => {
  const { selected, limit, order, depth, view } = opts;
  const selectedName = selected ?? "";

  const orderChips = [
    chip("Newest", receiptHref({ selected: selectedName, order: "desc", limit, depth, view }), order === "desc"),
    chip("Oldest", receiptHref({ selected: selectedName, order: "asc", limit, depth, view }), order === "asc"),
  ].join("");

  const windowChips = [50, 200, 1000].map((n) =>
    chip(`${n}`, receiptHref({ selected: selectedName, order, limit: n, depth, view }), limit === n)
  ).join("");

  const depthChips = [1, 2, 3].map((d) =>
    chip(`${d}`, receiptHref({ selected: selectedName, order, limit, depth: d, view }), depth === d)
  ).join("");

  return `<!doctype html>
<html class="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Receipt Browser</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/assets/factory.css?v=${CSS_VERSION}" />
  <script src="/assets/htmx.min.js?v=${CSS_VERSION}"></script>
  <script src="/assets/htmx-ext-sse.js?v=${CSS_VERSION}"></script>
</head>
<body data-receipt-browser ${sseConnectAttrs("/receipt/stream")}>
  <div class="relative flex min-h-screen flex-col lg:grid lg:h-screen lg:min-h-0 lg:grid-cols-[280px_minmax(0,1fr)] xl:grid-cols-[280px_minmax(0,1fr)_320px] lg:overflow-hidden">
    <div class="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_left,hsl(13_73%_55%_/_0.06),transparent_40%),radial-gradient(circle_at_bottom_right,hsl(210_38%_65%_/_0.06),transparent_40%)]"></div>

    <aside class="relative order-2 min-w-0 border-t border-sidebar-border bg-sidebar text-sidebar-foreground lg:order-none lg:min-h-0 lg:border-r lg:border-t-0">
      <div class="factory-scrollbar max-h-[40vh] overflow-x-hidden overflow-y-auto px-4 py-5 lg:h-screen lg:max-h-none md:px-5">
        <div class="text-lg font-bold text-foreground">Receipt Browser</div>
        <div class="mt-1 text-xs text-muted-foreground">Browse receipt chains \u2014 the single source of truth.</div>
        <a class="mt-3 block text-xs text-info no-underline hover:underline" href="/factory">\u2190 Factory</a>
        <div class="mt-5 ${sectionLabelClass}">Streams</div>
        <div id="receipt-folds"
             class="mt-3 grid gap-2"
             ${liveIslandAttrs({
               path: `/receipt/island/folds?selected=${encodeURIComponent(selectedName)}&order=${order}&limit=${limit}&depth=${depth}&view=${view}`,
               refreshOn: receiptFoldsRefreshOn,
             })}>
          ${opts.initialFoldsHtml ?? `<div class="text-xs text-muted-foreground">Loading streams\u2026</div>`}
        </div>
      </div>
    </aside>

    <main class="relative order-1 min-w-0 bg-background lg:order-none lg:min-h-0">
      <div class="factory-scrollbar flex min-h-screen flex-col px-5 py-6 lg:h-screen lg:min-h-0 lg:overflow-y-auto md:px-8">
        <div class="flex items-center justify-between gap-3">
          <div>
            <div class="text-base font-bold text-foreground">Receipts</div>
            <div class="mt-1 text-xs text-muted-foreground">Every event is a receipt. Click to inspect.</div>
          </div>
          <div class="text-xs text-muted-foreground truncate">${selected ? esc(selected) : "No stream selected"}</div>
        </div>

        <div class="mt-4 flex flex-wrap items-center gap-2 border border-border bg-muted px-4 py-3">
          ${chipLabel("View")}${viewTabs({ selected: selectedName, order, limit, depth, view })}
          ${chipLabel("Order")}${orderChips}
          ${chipLabel("Window")}${windowChips}
          ${chipLabel("Depth")}${depthChips}
        </div>

        <div id="receipt-view"
             class="mt-4 grid gap-2"
             ${liveIslandAttrs({
               path: `/receipt/island/view?file=${encodeURIComponent(selectedName)}&view=${view}&order=${order}&limit=${limit}&depth=${depth}`,
               refreshOn: receiptRecordsRefreshOn,
             })}>
          ${opts.initialViewHtml ?? `<div class="text-xs text-muted-foreground">Loading receipts\u2026</div>`}
        </div>
      </div>
    </main>

    <aside class="relative hidden min-w-0 border-l border-sidebar-border bg-sidebar text-sidebar-foreground xl:block" id="receipt-side-wrapper">
      <div class="factory-scrollbar h-screen overflow-x-hidden overflow-y-auto px-4 py-5 md:px-5"
           id="receipt-side"
           ${liveIslandAttrs({
             path: `/receipt/island/side?file=${encodeURIComponent(selectedName)}&order=${order}&limit=${limit}&depth=${depth}&view=${view}`,
             refreshOn: receiptRecordsRefreshOn,
           })}>
        <div class="text-xs text-muted-foreground">Loading context\u2026</div>
      </div>
    </aside>
  </div>
  <script src="/assets/factory-client.js?v=${CSS_VERSION}"></script>
  <style>
    [data-receipt-row] .receipt-raw-block { display: none; }
    [data-receipt-row].receipt-expanded .receipt-raw-block { display: block; }
  </style>
</body>
</html>`;
};

export const receiptFoldsHtml = (
  files: ReadonlyArray<ReceiptStreamInfo>,
  selected?: string,
  order: "asc" | "desc" = "desc",
  limit = 200,
  depth = 2,
  view: ReceiptViewMode = "graph",
): string => {
  if (!files.length) return `<div class="text-xs text-muted-foreground">No receipt streams found.</div>`;
  return groupReceiptStreams(files, selected).map((group) => {
    const borderClass = group.selected ? "border-info/30" : "border-border hover:border-border";
    const streams = [...group.streams].sort((a, b) => {
      if (a.name === selected) return -1;
      if (b.name === selected) return 1;
      return b.mtime - a.mtime || a.name.localeCompare(b.name);
    });
    const streamRows = streams.map((stream) => {
      const active = stream.name === selected;
      return `<a class="block border ${active ? "border-info/25 bg-info/10" : "border-border/70 bg-background/35 hover:border-border"} px-2 py-2 no-underline transition" href="${esc(receiptHref({ selected: stream.name, order, limit, depth, view }))}">
        <div class="text-[11px] font-medium text-foreground break-all">${esc(streamChildLabel(stream.name, group))}</div>
        <div class="mt-1 text-[10px] text-muted-foreground">${formatReceiptCount(stream.size)} &middot; ${formatTime(stream.mtime)}</div>
      </a>`;
    }).join("");
    return `<details class="border ${borderClass} bg-muted px-3 py-2.5 transition" ${group.selected ? "open" : ""}>
      <summary class="cursor-pointer list-none">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <div class="text-[10px] font-semibold uppercase tracking-[0.14em] text-info/80">${esc(group.label)}</div>
            <div class="mt-1 font-mono text-xs font-semibold text-foreground break-all">${esc(group.id ?? group.key)}</div>
          </div>
          <div class="shrink-0 text-[10px] text-muted-foreground">${streams.length}</div>
        </div>
        <div class="mt-1 text-[10px] text-muted-foreground">${formatReceiptCount(group.size)} &middot; ${formatTime(group.mtime)}</div>
      </summary>
      ${group.objectiveId ? `<div class="mt-2 flex flex-wrap items-center gap-2">
        <a class="inline-flex items-center border border-info/25 bg-info/10 px-2 py-1 text-[10px] font-medium text-info no-underline transition hover:bg-info/15" href="${esc(objectiveHref(group.objectiveId))}">Open objective</a>
      </div>` : ""}
      <div class="mt-2 grid gap-1.5">${streamRows}</div>
    </details>`;
  }).join("");
};

export const receiptRecordsHtml = (opts: {
  readonly selected?: string;
  readonly records: ReadonlyArray<ReceiptRecord>;
  readonly order: "asc" | "desc";
  readonly limit: number;
  readonly total: number;
}): string => {
  const { selected, records, order, limit, total } = opts;
  if (!selected) return `<div class="text-xs text-muted-foreground">Select a stream to view receipts.</div>`;
  if (!records.length) return `<div class="text-xs text-muted-foreground">No receipts in this stream.</div>`;

  const countNote = total > records.length
    ? `<div class="text-xs text-muted-foreground">Showing ${records.length} of ${total} receipts (${order}, limit ${limit})</div>`
    : `<div class="text-xs text-muted-foreground">${total} receipts</div>`;

  const rows = records.map((r, idx) => {
    const type = receiptType(r);
    const hash = receiptHash(r);
    const ts = receiptTs(r);
    const summary = receiptSummary(r);
    const rawJson = r.data ? JSON.stringify(r.data, null, 2) : r.raw;

    return `<div class="cursor-pointer border border-border bg-muted px-3 py-2.5 transition hover:border-info/25" data-receipt-row data-idx="${idx}">
      <div class="text-[10px] font-semibold uppercase tracking-[0.1em] text-info/80">${esc(type)}</div>
      ${hash ? `<div class="mt-0.5 font-mono text-[10px] text-muted-foreground">${esc(hash)}</div>` : ""}
      ${ts ? `<div class="text-[10px] text-muted-foreground">${esc(ts)}</div>` : ""}
      <div class="mt-1 text-xs leading-5 text-card-foreground">${esc(summary)}</div>
      <div class="receipt-raw-block mt-2 max-h-[300px] overflow-y-auto  border border-border bg-muted px-3 py-2 font-mono text-[11px] leading-5 text-muted-foreground whitespace-pre-wrap break-all">${esc(rawJson)}</div>
    </div>`;
  }).join("");

  return countNote + rows;
};

const severityClass = (severity: "info" | "warning" | "danger" = "info"): string => {
  if (severity === "danger") return "border-danger/40 bg-danger/10 text-danger";
  if (severity === "warning") return "border-warning/40 bg-warning/10 text-warning";
  return "border-info/25 bg-info/5 text-info";
};

const compactSeqRange = (first: number, last: number): string =>
  first === last ? `seq ${first}` : `seq ${first} -> ${last}`;

const compactTimeRange = (first: number, last: number): string =>
  first === last ? formatTime(first) : `${formatTime(first)} -> ${formatTime(last)}`;

const receiptNodeHtml = (node: ReceiptGraphNode): string => `
  <div class="relative border ${severityClass(node.severity)} px-4 py-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="text-xs font-semibold text-foreground">${esc(node.label)}${node.count > 1 ? ` <span class="text-muted-foreground">x${node.count}</span>` : ""}</div>
      <div class="text-[10px] uppercase tracking-[0.1em] text-muted-foreground">${esc(node.lane)}</div>
    </div>
    ${node.identity ? `<div class="mt-1 font-mono text-[10px] text-muted-foreground break-all">${esc(node.identity)}</div>` : ""}
    ${node.summary ? `<div class="mt-2 text-xs leading-5 text-card-foreground">${esc(truncateText(node.summary, 220))}</div>` : ""}
    <div class="mt-2 text-[10px] text-muted-foreground">${esc(compactSeqRange(node.firstSeq, node.lastSeq))} &middot; ${esc(compactTimeRange(node.firstTs, node.lastTs))}</div>
  </div>`;

const receiptGraphHtml = (analysis: ReceiptStreamAnalysis): string => {
  if (analysis.graph.nodes.length === 0) return `<div class="text-xs text-muted-foreground">No graphable receipts in this stream.</div>`;
  const nodes = [...analysis.graph.nodes].sort((left, right) => left.firstSeq - right.firstSeq);
  const edgeCountByNode = new Map<string, number>();
  for (const edge of analysis.graph.edges) {
    edgeCountByNode.set(edge.from, (edgeCountByNode.get(edge.from) ?? 0) + 1);
  }
  const rows = nodes.map((node, index) => {
    const fanout = edgeCountByNode.get(node.id) ?? 0;
    return `<div class="grid gap-2">
      ${receiptNodeHtml(node)}
      ${index < nodes.length - 1 ? `<div class="ml-6 flex items-center gap-2 text-[10px] text-muted-foreground">
        <span class="h-6 w-px bg-border"></span>
        <span>${fanout > 1 ? `${fanout} causal edges` : "next receipt group"}</span>
      </div>` : ""}
    </div>`;
  }).join("");
  return `
    <div class="grid gap-3">
      <div class="${softPanelClass} p-4">
        <div class="${sectionLabelClass}">Causal Graph</div>
        <div class="mt-2 text-xs text-muted-foreground">Grouped by objective, task, candidate, job, run, memory, and stream-level identity. Repeated receipts are collapsed into count-bearing nodes.</div>
        <div class="mt-3 grid grid-cols-2 gap-2 text-[11px] text-muted-foreground md:grid-cols-4">
          <div>${analysis.graph.nodes.length} nodes</div>
          <div>${analysis.graph.edges.length} edges</div>
          <div>${analysis.health.findings.filter((item) => item.severity === "danger").length} critical findings</div>
          <div>${analysis.ordered.length} receipts analyzed</div>
        </div>
      </div>
      <div class="grid gap-2">${rows}</div>
    </div>`;
};

const receiptTimelineHtml = (analysis: ReceiptStreamAnalysis, order: "asc" | "desc"): string => {
  const groups = order === "desc" ? [...analysis.timelineGroups].reverse() : analysis.timelineGroups;
  if (groups.length === 0) return `<div class="text-xs text-muted-foreground">No receipts in this stream.</div>`;
  const rows = groups.map((group: ReceiptTimelineGroup, index) => {
    const rawPreview = group.records.slice(0, 8).map((record) => {
      const rawJson = record.data ? JSON.stringify(record.data, null, 2) : record.raw;
      return `<div class="border-t border-border py-2">
        <div class="font-mono text-[10px] text-muted-foreground">${esc(compactSeqRange(record.data?.seq as number, record.data?.seq as number))}</div>
        <pre class="mt-1 whitespace-pre-wrap break-all font-mono text-[11px] leading-5 text-muted-foreground">${esc(rawJson)}</pre>
      </div>`;
    }).join("");
    return `<details class="border border-border bg-muted px-3 py-2.5" ${index < 4 ? "open" : ""}>
      <summary class="cursor-pointer list-none">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div class="text-xs font-semibold text-foreground">${esc(group.label)}${group.count > 1 ? ` <span class="text-muted-foreground">x${group.count}</span>` : ""}</div>
            ${group.summary ? `<div class="mt-1 text-xs leading-5 text-card-foreground">${esc(truncateText(group.summary, 220))}</div>` : ""}
          </div>
          <span class="border px-2 py-1 text-[10px] ${severityClass(group.severity)}">${esc(group.severity ?? "info")}</span>
        </div>
        <div class="mt-2 text-[10px] text-muted-foreground">${esc(compactSeqRange(group.firstSeq, group.lastSeq))} &middot; ${esc(compactTimeRange(group.firstTs, group.lastTs))}</div>
      </summary>
      <div class="mt-2">${rawPreview}${group.records.length > 8 ? `<div class="pt-2 text-[10px] text-muted-foreground">${group.records.length - 8} more receipts collapsed in this group.</div>` : ""}</div>
    </details>`;
  }).join("");
  return `
    <div class="${softPanelClass} p-4">
      <div class="${sectionLabelClass}">Grouped Timeline</div>
      <div class="mt-2 text-xs text-muted-foreground">Exact chronological receipt order with adjacent repeated event bodies and repeated transition classes collapsed into expandable groups.</div>
    </div>
    <div class="grid gap-2">${rows}</div>`;
};

const healthFindingHtml = (finding: ReceiptHealthFinding): string => `
  <div class="border ${severityClass(finding.severity)} px-4 py-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="text-xs font-semibold text-foreground">${esc(finding.title)}</div>
      <div class="text-[10px] uppercase tracking-[0.1em] text-muted-foreground">${esc(finding.severity)}</div>
    </div>
    <div class="mt-1 text-xs leading-5 text-card-foreground">${esc(finding.detail)}</div>
    ${(finding.count || finding.firstSeq || finding.lastSeq) ? `<div class="mt-2 text-[10px] text-muted-foreground">${[
      finding.count ? `${finding.count} receipts` : undefined,
      finding.firstSeq && finding.lastSeq ? compactSeqRange(finding.firstSeq, finding.lastSeq) : undefined,
    ].filter(Boolean).map((item) => esc(item!)).join(" &middot; ")}</div>` : ""}
  </div>`;

const receiptHealthHtml = (analysis: ReceiptStreamAnalysis): string => {
  const findings = analysis.health.findings.length
    ? analysis.health.findings.map(healthFindingHtml).join("")
    : `<div class="border border-border bg-muted px-4 py-3 text-xs text-muted-foreground">No duplicate or replay warnings found in the analyzed window.</div>`;
  const counts = analysis.health.eventCounts.slice(0, 24).map((entry) => `
    <div class="grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-b border-border/60 py-1.5 last:border-0">
      <div class="truncate text-xs text-card-foreground">${esc(entry.type)}</div>
      <div class="font-mono text-xs text-muted-foreground">${entry.count}</div>
    </div>`).join("");
  return `
    <div class="grid gap-3">
      <section class="${softPanelClass} p-4">
        <div class="${sectionLabelClass}">Health</div>
        <div class="mt-2 text-xs text-muted-foreground">Duplicate/replay warnings, terminal-after-active checks, telemetry floods, and top event counts for this stream.</div>
      </section>
      <section class="grid gap-2">${findings}</section>
      <section class="${softPanelClass} p-4">
        <div class="${sectionLabelClass}">Event Counts</div>
        <div class="mt-3">${counts}</div>
      </section>
    </div>`;
};

export const receiptViewHtml = (opts: {
  readonly selected?: string;
  readonly view: ReceiptViewMode;
  readonly order: "asc" | "desc";
  readonly limit: number;
  readonly depth: number;
  readonly total: number;
  readonly records: ReadonlyArray<ReceiptRecord>;
  readonly analysis?: ReceiptStreamAnalysis;
}): string => {
  if (!opts.selected) return `<div class="text-xs text-muted-foreground">Select a stream to view receipts.</div>`;
  if (opts.view === "raw") {
    return receiptRecordsHtml({
      selected: opts.selected,
      records: opts.records,
      order: opts.order,
      limit: opts.limit,
      total: opts.total,
    });
  }
  if (!opts.analysis) return `<div class="text-xs text-muted-foreground">No receipts in this stream.</div>`;
  if (opts.view === "timeline") return receiptTimelineHtml(opts.analysis, opts.order);
  if (opts.view === "health") return receiptHealthHtml(opts.analysis);
  return receiptGraphHtml(opts.analysis);
};

export const receiptSideHtml = (opts: {
  readonly selected?: string;
  readonly order: "asc" | "desc";
  readonly limit: number;
  readonly depth: number;
  readonly view?: ReceiptViewMode;
  readonly total: number;
  readonly shown: number;
  readonly fileMeta?: { readonly size: number; readonly mtime: number };
  readonly timeline?: ReadonlyArray<{ readonly label: string; readonly count: number }>;
}): string => {
  const { selected, order, limit, depth, total, shown, fileMeta, timeline } = opts;
  const view = opts.view ?? "graph";
  const cardClass = `${softPanelClass} p-4`;

  const timelineTotal = timeline?.reduce((acc, b) => acc + b.count, 0) ?? 0;
  const timelineRows = timeline?.map((b) => {
    const pct = timelineTotal ? Math.round((b.count / timelineTotal) * 100) : 0;
    return `<div class="grid gap-1.5">
      <div class="text-[11px] text-muted-foreground">${esc(b.label)} \u00b7 ${b.count}</div>
      <div class="relative h-1.5 overflow-hidden  bg-secondary">
        <span class="absolute inset-0 bg-info/70" style="width:${pct}%"></span>
      </div>
    </div>`;
  }).join("") ?? "";

  const orderChips = [
    chip("Newest", receiptHref({ selected: selected ?? "", order: "desc", limit, depth, view }), order === "desc"),
    chip("Oldest", receiptHref({ selected: selected ?? "", order: "asc", limit, depth, view }), order === "asc"),
  ].join("");

  const limitChips = [50, 200, 1000].map((n) =>
    chip(`${n}`, receiptHref({ selected: selected ?? "", order, limit: n, depth, view }), limit === n)
  ).join("");

  const depthChips = [1, 2, 3].map((d) =>
    chip(`${d}`, receiptHref({ selected: selected ?? "", order, limit, depth: d, view }), depth === d)
  ).join("");

  return `
  <section class="${cardClass}">
    <div class="${sectionLabelClass}">Stream</div>
    ${selected ? `<div class="mt-3 grid gap-1.5 text-xs text-card-foreground">
      <div class="truncate">${esc(selected)}</div>
      ${fileMeta ? `<div class="text-muted-foreground">${formatReceiptCount(fileMeta.size)} \u00b7 ${formatTime(fileMeta.mtime)}</div>` : ""}
      <div class="text-muted-foreground">Showing ${shown}/${total} receipts</div>
      <div class="text-muted-foreground">Order: ${order} \u00b7 Limit: ${limit}</div>
    </div>` : `<div class="mt-3 text-xs text-muted-foreground">Select a stream.</div>`}
  </section>

  <section class="${cardClass}">
    <div class="${sectionLabelClass}">Controls</div>
    <div class="mt-3 flex flex-wrap gap-1.5">
      ${chipLabel("Order")}${orderChips}
    </div>
    <div class="mt-2 flex flex-wrap gap-1.5">
      ${chipLabel("Limit")}${limitChips}
    </div>
    <div class="mt-2 flex flex-wrap gap-1.5">
      ${chipLabel("Depth")}${depthChips}
    </div>
  </section>

  ${timelineRows ? `<section class="${cardClass}">
    <div class="${sectionLabelClass}">Window Timeline</div>
    <div class="mt-2 text-[11px] text-muted-foreground">Built from the current result window to keep stream inspection responsive.</div>
    <div class="mt-3 grid gap-2">${timelineRows}</div>
  </section>` : ""}`;
};
