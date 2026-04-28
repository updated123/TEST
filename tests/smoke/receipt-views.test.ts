import { test, expect } from "bun:test";

import {
  analyzeReceiptStream,
  type ReceiptRecord,
} from "../../packages/receipt-app/src/adapters/receipt-tools";
import { receiptFoldsHtml } from "../../packages/receipt-app/src/views/receipt";

const record = (seq: number, body: Record<string, unknown>): ReceiptRecord => ({
  raw: JSON.stringify({ stream: "factory/objectives/objective_test", seq, ts: seq * 1000, hash: `hash_${seq}`, body }),
  data: {
    stream: "factory/objectives/objective_test",
    seq,
    ts: seq * 1000,
    hash: `hash_${seq}`,
    body,
  },
});

test("receipt stream analysis groups repeated transitions for graph, timeline, and health views", () => {
  const analysis = analyzeReceiptStream([
    record(1, { type: "objective.created", objectiveId: "objective_test" }),
    record(2, { type: "objective.slot.admitted", objectiveId: "objective_test" }),
    record(3, { type: "objective.blocked", objectiveId: "objective_test", status: "blocked" }),
    record(4, { type: "objective.slot.released", objectiveId: "objective_test", reason: "blocked" }),
    record(5, { type: "objective.slot.released", objectiveId: "objective_test", reason: "blocked" }),
    record(6, { type: "objective.slot.released", objectiveId: "objective_test", reason: "blocked" }),
  ]);

  const releaseNode = analysis.graph.nodes.find((node) => node.label === "objective.slot.released");
  const releaseTimelineGroup = analysis.timelineGroups.find((group) => group.label === "objective.slot.released");

  expect(releaseNode?.count).toBe(3);
  expect(releaseNode?.severity).toBe("danger");
  expect(releaseTimelineGroup?.count).toBe(3);
  expect(releaseTimelineGroup?.firstSeq).toBe(4);
  expect(releaseTimelineGroup?.lastSeq).toBe(6);
  expect(analysis.health.findings.some((finding) =>
    finding.title === "Repeated transition objective.slot.released" &&
    finding.count === 3 &&
    finding.severity === "danger"
  )).toBe(true);
});

test("receipt stream list nests objective-related streams under the objective", () => {
  const html = receiptFoldsHtml([
    {
      name: "factory/objectives/objective_mabcdef_01",
      size: 12,
      mtime: 1_776_999_760_514,
    },
    {
      name: "memory/factory/objectives/objective_mabcdef_01/tasks/task_01",
      size: 3,
      mtime: 1_776_999_760_510,
    },
    {
      name: "jobs/job_factory_objective_mabcdef_01_task_01",
      size: 7,
      mtime: 1_776_999_760_512,
    },
  ], "factory/objectives/objective_mabcdef_01", "desc", 20, 2, "graph");

  expect(html).toContain("Open objective");
  expect(html).toContain("/factory?objective=objective_mabcdef_01");
  expect(html).toContain("/receipt?file=factory%2Fobjectives%2Fobjective_mabcdef_01");
  expect(html).toContain("Objective");
  expect(html).toContain("objective receipt stream");
  expect(html).toContain("memory/tasks/task_01");
  expect(html.match(/<details/g)?.length).toBe(1);
});
