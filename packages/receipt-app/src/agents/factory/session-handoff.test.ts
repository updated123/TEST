import { describe, expect, it } from "bun:test";

import { writeObjectiveProgressToAppChatSession } from "./session-handoff";

describe("objective progress app-chat bridge", () => {
  it("mirrors recent objective receipts as durable activity steps", async () => {
    const receiptsByStream = new Map<string, Array<{ readonly body: unknown; readonly ts: number; readonly hash: string }>>();
    const runtime = {
      async chain(stream: string) {
        return receiptsByStream.get(stream) ?? [];
      },
      async execute(stream: string, command: { readonly eventId: string; readonly event: unknown }) {
        const receipts = receiptsByStream.get(stream) ?? [];
        receipts.push({
          body: command.event,
          ts: receipts.length + 1,
          hash: command.eventId,
        });
        receiptsByStream.set(stream, receipts);
      },
    };

    await writeObjectiveProgressToAppChatSession({
      agentRuntime: runtime as never,
      repoRoot: "/repo/root",
      chatId: "thread-1",
      objective: {
        objectiveId: "objective_123",
        title: "Infrastructure audit",
        status: "running",
        phase: "collecting_evidence",
        latestSummary: "Collecting evidence.",
      },
      recentReceipts: [
        {
          type: "objective.created",
          hash: "hash-created",
          ts: 1,
          summary: "Objective created: Infrastructure audit",
        },
        {
          type: "task.added",
          hash: "hash-task",
          ts: 2,
          taskId: "task_01",
          summary: "task_01 added: Inspect AWS guardrails",
        },
        {
          type: "objective.execution.updated",
          hash: "hash-computer",
          ts: 3,
          summary: "Remote Codex started on computer receipt-objective-123.",
        },
        {
          type: "task.phase.transitioned",
          hash: "hash-phase",
          ts: 4,
          taskId: "task_01",
          summary: "task_01 phase -> collecting_evidence",
        },
        {
          type: "investigation.reported",
          hash: "hash-report",
          ts: 5,
          taskId: "task_01",
          summary: "Collected AWS public exposure evidence.",
        },
      ],
    });

    const allReceipts = [...receiptsByStream.values()].flat();
    const notes = allReceipts
      .map((receipt) => receipt.body)
      .filter((body): body is { readonly type: string; readonly note?: string } =>
        typeof body === "object" && body !== null && (body as { readonly type?: unknown }).type === "run.status")
      .map((body) => body.note)
      .filter((note): note is string => Boolean(note));

    expect(notes).toContain("task_01 added: Inspect AWS guardrails");
    expect(notes).toContain("Remote Codex started on computer receipt-objective-123.");
    expect(notes).toContain("task_01 phase -> collecting_evidence");
    expect(notes).toContain("task_01: Collected AWS public exposure evidence.");
    expect(notes.join("\n")).not.toContain("Objective created");
  });
});
