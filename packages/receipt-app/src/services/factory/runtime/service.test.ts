import { describe, expect, it } from "bun:test";

import type {
  FactoryInvestigationTaskReport,
  FactoryState,
} from "../../../modules/factory";
import { FactoryService } from "./service";

const report = (
  taskId: string,
  conclusion: string,
  evidenceCount: number,
  scriptCount: number,
  evidenceRecordCount = 0,
): FactoryInvestigationTaskReport => ({
  taskId,
  candidateId: `${taskId}_candidate_01`,
  outcome: "partial",
  summary: conclusion,
  handoff: conclusion,
  completion: {
    changed: [],
    proof: [],
    remaining: [],
  },
  report: {
    conclusion,
    evidence: Array.from({ length: evidenceCount }, (_, index) => ({
      title: `${taskId} finding ${index + 1}`,
      summary: `${taskId} evidence ${index + 1}`,
    })),
    ...(evidenceRecordCount > 0
      ? {
          evidenceRecords: Array.from({ length: evidenceRecordCount }, (_, index) => ({
            objective_id: "objective_test",
            task_id: taskId,
            timestamp: index + 1,
            tool_name: "aws",
            command_or_api: `aws command ${index + 1}`,
            inputs: {},
            outputs: { ok: true },
            summary_metrics: {},
          })),
        }
      : {}),
    scriptsRun: Array.from({ length: scriptCount }, (_, index) => ({
      command: `${taskId} command ${index + 1}`,
      summary: `${taskId} script ${index + 1}`,
      status: "ok",
    })),
    disagreements: [],
    nextSteps: [],
  },
  artifactRefs: {},
  reportedAt: 1,
});

describe("FactoryService investigation synthesis", () => {
  it("uses the strongest report conclusion instead of concatenating task summaries", () => {
    const service = Object.create(FactoryService.prototype) as {
      buildFinalInvestigationReport(state: FactoryState): {
        readonly conclusion: string;
        readonly evidence: ReadonlyArray<{ readonly title: string }>;
        readonly scriptsRun: ReadonlyArray<{ readonly command: string }>;
        readonly evidenceRecords?: ReadonlyArray<unknown>;
      };
    };
    const state = {
      latestSummary: "stale summary",
      workflow: {
        tasksById: {
          task_01: { status: "approved" },
          task_02: { status: "approved" },
          task_03: { status: "approved" },
        },
      },
      investigation: {
        reportOrder: ["task_01", "task_02", "task_03"],
        reports: {
          task_01: report("task_01", "First partial audit.", 2, 1),
          task_02: report("task_02", "Best top-10 audit.", 10, 10, 8),
          task_03: report("task_03", "Later narrow follow-up.", 3, 1),
        },
      },
    } as unknown as FactoryState;

    const synthesized = service.buildFinalInvestigationReport(state);

    expect(synthesized.conclusion).toBe("Best top-10 audit.");
    expect(synthesized.conclusion).not.toContain("task_01:");
    expect(synthesized.evidence[0]?.title).toBe("task_02 finding 1");
    expect(synthesized.scriptsRun[0]?.command).toBe("task_02 command 1");
    expect(synthesized.evidenceRecords?.length).toBe(8);
  });

  it("uses the final investigation report as the completed handoff summary", async () => {
    const service = Object.create(FactoryService.prototype) as {
      git: { repoRoot: string };
      profileRoot?: string;
      loadTerminalRenderArtifacts(input: unknown): Promise<ReadonlyArray<unknown>>;
      buildRenderedObjectiveHandoffEvent(input: {
        readonly state: FactoryState;
        readonly status: "completed";
        readonly summary: string;
        readonly sourceUpdatedAt: number;
      }): Promise<{
        readonly summary: string;
        readonly renderedBody?: string;
      }>;
    };
    service.git = { repoRoot: process.cwd() };
    service.profileRoot = `${process.cwd()}/profiles`;
    service.loadTerminalRenderArtifacts = async () => [];
    const state = {
      objectiveId: "objective_test",
      title: "Read-only audit",
      objectiveMode: "investigation",
      latestSummary: "Captured the active AWS caller identity and CLI profile context.",
      profile: {
        rootProfileId: "infrastructure",
        rootProfileLabel: "Infrastructure",
        resolvedProfileHash: "hash",
      },
      workflow: {
        tasksById: {
          task_01: { status: "approved" },
          task_02: { status: "approved" },
        },
      },
      investigation: {
        synthesized: {
          summary: "Captured the active AWS caller identity and CLI profile context.",
          report: report("stale", "Captured the active AWS caller identity and CLI profile context.", 1, 1).report,
          taskIds: ["task_01"],
          synthesizedAt: 1,
        },
        reportOrder: ["task_01", "task_02"],
        reports: {
          task_01: report("task_01", "Captured the active AWS caller identity and CLI profile context.", 1, 1),
          task_02: report("task_02", "Best top-10 audit.", 10, 8, 6),
        },
      },
      candidateOrder: [],
      candidates: {},
    } as unknown as FactoryState;

    const handoff = await service.buildRenderedObjectiveHandoffEvent({
      state,
      status: "completed",
      summary: "Captured the active AWS caller identity and CLI profile context.",
      sourceUpdatedAt: 1,
    });

    expect(handoff.summary).toBe("Best top-10 audit.");
    expect(handoff.renderedBody).toContain("Best top-10 audit.");
    expect(handoff.renderedBody?.startsWith("Summary\nBest top-10 audit.")).toBe(true);
  });
});

describe("FactoryService monitor recovery", () => {
  it("recovers a child-exit task from persisted last-message output", async () => {
    const service = Object.create(FactoryService.prototype) as unknown as {
      recoverPersistedStaleTaskResult(job: unknown): Promise<boolean>;
      runMonitorJob(
        job: Parameters<FactoryService["runMonitorJob"]>[0],
        control: Parameters<FactoryService["runMonitorJob"]>[1],
      ): ReturnType<FactoryService["runMonitorJob"]>;
      queue: {
        getJob(jobId: string): Promise<unknown>;
      };
    };
    const codexJob = {
      id: "job_codex",
      status: "running",
      payload: {
        kind: "factory.task.run",
        objectiveId: "objective_test",
      },
      result: {
        interruptionKind: "child_exit",
      },
      createdAt: 1,
      updatedAt: 1,
    };
    service.queue = {
      getJob: async (jobId: string) => jobId === "job_codex" ? codexJob : undefined,
    };
    service.recoverPersistedStaleTaskResult = async (job: unknown) => job === codexJob;

    const result = await service.runMonitorJob({
      kind: "factory.task.monitor",
      objectiveId: "objective_test",
      taskId: "task_01",
      candidateId: "task_01_candidate_01",
      codexJobId: "job_codex",
      stdoutPath: "/tmp/missing.stdout",
      stderrPath: "/tmp/missing.stderr",
      taskPrompt: "Investigate routes",
      splitDepth: 0,
      objectiveMode: "investigation",
      severity: 1,
      evidenceDir: "/tmp/missing-evidence",
    }, {
      shouldAbort: async () => false,
      sleep: async () => undefined,
    });

    expect(result.status).toBe("recovered_task_result");
    expect(result.interruptionKind).toBe("child_exit");
  });
});
