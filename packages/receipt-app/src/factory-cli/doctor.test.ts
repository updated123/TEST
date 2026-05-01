import { describe, expect, it } from "bun:test";

import {
  detectDoctorContextIssues,
  detectDoctorMemoryScopeIssues,
  detectDoctorOutputShapeSignals,
  detectDoctorProfileIssues,
  renderFactoryDoctorText,
  type FactoryDoctorReport,
} from "./doctor";

describe("Factory doctor deterministic evidence signals", () => {
  it("flags legacy repo-shared memory scopes", () => {
    const issues = detectDoctorMemoryScopeIssues({
      memoryConfig: {
        scopes: [
          { key: "repo", scope: "factory/repo/shared" },
        ],
      },
      contextPack: {
        contextSources: {
          repoSharedMemoryScope: "factory/repo/shared",
        },
      },
    });

    expect(issues.join("\n")).toContain("factory/repo/shared");
  });

  it("accepts repo-keyed shared memory scopes", () => {
    const issues = detectDoctorMemoryScopeIssues({
      memoryConfig: {
        scopes: [
          { key: "repo", scope: "repos/repo_abc123/shared" },
        ],
      },
      contextPack: {
        contextSources: {
          repoSharedMemoryScope: "repos/repo_abc123/shared",
        },
      },
    });

    expect(issues).toEqual([]);
  });

  it("flags missing worker context packet files", () => {
    expect(detectDoctorContextIssues({ taskRun: undefined })).toContain("No Factory task run packet was found for the target.");
  });

  it("flags Factory self-improvement memory leaked into unrelated repo objectives", () => {
    const issues = detectDoctorContextIssues({
      prompt: "Investigate authentication routes in comfy-api and produce a table.",
      taskRun: {
        contextPack: {
          json: {
            memory: {
              systemImprovement: "Selected improvement: tune Factory orchestration.",
            },
            contextSources: {},
          },
          resolvedPath: "/tmp/context-pack.json",
        },
        contextSummary: {
          text: "## What Matters\nRepo-wide improvement signal: Selected improvement: tune Factory orchestration.",
          resolvedPath: "/tmp/context.md",
        },
        memoryScript: {
          resolvedPath: "/tmp/memory.cjs",
        },
        receiptCli: {
          resolvedPath: "/tmp/receipt-cli.md",
        },
      } as never,
    });

    expect(issues.join("\n")).toContain("unrelated target-repo objective");
  });

  it("flags software repo work running under generalist", () => {
    const issues = detectDoctorProfileIssues({
      prompt: "Investigate authentication routes and handlers in this API repo",
      profileId: "generalist",
      repoRoot: "/Users/kishore/comfy-api",
    });

    expect(issues.join("\n")).toContain("software profile");
  });

  it("flags missing requested table shape", () => {
    const signals = detectDoctorOutputShapeSignals({
      prompt: "Produce a chart/table listing method, path, handler, auth mechanism, purpose, middleware, and totals.",
      finalText: "The service uses bearer auth and API keys.",
      result: {
        presentation: {
          renderHint: "report",
        },
      },
    });

    expect(signals.join("\n")).toContain("chart/table");
    expect(signals.join("\n")).toContain("does not appear to contain");
    expect(signals.join("\n")).toContain("renderHint was report");
  });
});

describe("Factory doctor rendering", () => {
  it("renders principal review sections", () => {
    const report: FactoryDoctorReport = {
      kind: "factory.doctor",
      evidence: {
        requestedId: "objective_test",
        generatedAt: 1,
        repoRoot: "/repo",
        dataDir: "/repo/.receipt/data",
        resolved: {
          kind: "objective",
          id: "objective_test",
          stream: "factory/objectives/objective_test",
          matchedBy: "objective-id",
          ambiguousMatches: [],
          latest: false,
        },
        links: {
          objectiveId: "objective_test",
          streams: ["factory/objectives/objective_test"],
        },
        summary: {
          title: "Investigate routes",
          status: "completed",
        },
        inputs: {},
        outputs: {},
        warnings: [],
        deterministicSignals: {
          memoryScopeIssues: ["legacy scope"],
          contextIssues: [],
          profileIssues: [],
          outputShapeSignals: ["missing table"],
          evidenceSignals: [],
        },
        investigation: {
          objectiveMode: "investigation",
          assessment: {
            verdict: "strong",
            easyRouteRisk: "low",
            efficiency: "efficient",
            controlChurn: "low",
            contractCriteriaCount: 3,
            alignmentVerdict: "not_applicable",
            correctiveSteerIssued: false,
            alignedAfterCorrection: false,
            recommendationApplied: false,
            controllerCorrectionWorked: false,
            proofPresent: true,
            repoDiffProduced: false,
            followUpValidation: "not-requested",
            interventionRequired: false,
            notes: [],
          },
          anomalies: [],
          recommendations: [],
        },
      },
      review: {
        verdict: "react",
        confidence: "high",
        principalSummary: "The run completed but missed the requested table shape.",
        memoryReview: {
          score: 70,
          findings: ["Memory was readable."],
          staleOrIrrelevantItems: ["legacy scope"],
          missingMemory: [],
          recommendation: "Use repo-keyed memory.",
        },
        contextReview: {
          score: 75,
          findings: ["Context was mostly present."],
          missingContext: [],
          profileFit: "software would fit better",
          recommendation: "Route software work to software.",
        },
        answerReview: {
          score: 55,
          satisfiedRequirements: ["Found auth mechanisms."],
          missingRequirements: ["Route chart columns."],
          outputShapeIssues: ["No table."],
          evidenceGaps: [],
        },
        recommendedAction: {
          action: "react",
          operatorCommand: "receipt factory react objective_test --message \"Return the route table.\"",
          suggestedNote: "Return the route table.",
          rationale: "The answer missed required shape.",
        },
      },
      artifactRefs: {},
    };

    const text = renderFactoryDoctorText(report);

    expect(text).toContain("## Principal Engineer Summary");
    expect(text).toContain("## Memory");
    expect(text).toContain("## Context");
    expect(text).toContain("## Final Answer");
    expect(text).toContain("receipt factory react objective_test");
  });
});
