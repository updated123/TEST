import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";

import {
  DEFAULT_FACTORY_OBJECTIVE_PROFILE,
  initialFactoryState,
  type FactoryObjectiveProfileSnapshot,
  type FactoryState,
  type FactoryTaskRecord,
} from "../../modules/factory";
import { buildFactoryTaskContextPack } from "./context/task-context";
import { systemImprovementArtifactPaths } from "./system-improvement-artifacts";
import {
  buildTaskMemoryScopes,
  factoryRepoSharedMemoryScope,
  renderTaskContextSummary,
} from "./task-packets";

describe("Factory task packets", () => {
  it("uses the target repo key for repo-shared worker memory", () => {
    const task = {
      taskId: "task_01",
      title: "Inspect repo memory",
      prompt: "Use the repo-scoped context",
    } as FactoryTaskRecord;
    const state = {
      objectiveId: "objective_test",
      title: "Inspect context isolation",
    } as FactoryState;

    const repoScope = factoryRepoSharedMemoryScope("repo_abc123");
    const scopes = buildTaskMemoryScopes(state, task, "candidate_01", task.prompt, repoScope);

    expect(scopes.find((scope) => scope.key === "repo")?.scope).toBe("repos/repo_abc123/shared");
  });

  it("surfaces persisted system improvement guidance in normal worker context", async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "factory-task-packets-"));
    try {
      const artifactPaths = systemImprovementArtifactPaths(dataDir);
      await fs.mkdir(artifactPaths.root, { recursive: true });
      await fs.writeFile(
        artifactPaths.jsonPath,
        JSON.stringify({
          generatedAt: 1,
          healthStatus: "action_needed",
          auditSummary: {
            objectivesAudited: 6,
            weakObjectives: 3,
            strongObjectives: 3,
            topAnomalies: [{ category: "context_scope_leak", count: 2 }],
          },
          dstSummary: {
            streamCount: 10,
            integrityFailures: 0,
            replayFailures: 1,
            deterministicFailures: 0,
          },
          contextSummary: {
            runCount: 12,
            hardFailureCount: 2,
            compatibilityWarningCount: 1,
            replayFailures: 1,
            deterministicFailures: 0,
          },
          recommendations: [
            {
              summary: "Route repo-shared memory through the active repo key.",
              scope: "factory/context",
              confidence: "high",
              suggestedFix: "Replace global repo memory scopes with repo-keyed scopes in worker packets.",
              anomalyPatterns: ["cross_repo_memory_bleed"],
              successMetrics: [],
              acceptanceChecks: ["worker packets show repo-keyed shared memory"],
            },
          ],
          selectedRecommendation: {
            summary: "Route repo-shared memory through the active repo key.",
            scope: "factory/context",
            confidence: "high",
            suggestedFix: "Replace global repo memory scopes with repo-keyed scopes in worker packets.",
            anomalyPatterns: ["cross_repo_memory_bleed"],
            successMetrics: [],
            acceptanceChecks: ["worker packets show repo-keyed shared memory"],
          },
        }),
      );
      await fs.writeFile(artifactPaths.textPath, "# Repo system improvement\n");

      const task: FactoryTaskRecord = {
        nodeId: "task_01",
        dependsOn: [],
        status: "running",
        taskId: "task_01",
        taskKind: "planned",
        title: "Inspect repository context",
        prompt: "Determine whether the worker packet includes repo learning context.",
        workerType: "codex",
        executionMode: "worktree",
        baseCommit: "HEAD",
        skillBundlePaths: [],
        contextRefs: [],
        artifactRefs: {},
        createdAt: 1,
      };
      const state: FactoryState = {
        ...initialFactoryState,
        objectiveId: "objective_test",
        title: "Investigate worker context",
        prompt: "Make sure the packet carries the current repo guidance.",
        objectiveMode: "investigation",
        severity: 1,
        profile: DEFAULT_FACTORY_OBJECTIVE_PROFILE,
        createdAt: 1,
        updatedAt: 1,
        workflow: {
          ...initialFactoryState.workflow,
          objectiveId: "objective_test",
          taskIds: [task.taskId],
          tasksById: {
            [task.taskId]: task,
          },
          updatedAt: 1,
        },
      };
      const profile = {
        ...DEFAULT_FACTORY_OBJECTIVE_PROFILE,
        rootProfileId: "software",
        rootProfileLabel: "Software Engineer",
      } as FactoryObjectiveProfileSnapshot;

      const pack = await buildFactoryTaskContextPack({
        runtime: {
          chain: async () => [],
        } as never,
        memoryTools: undefined,
        dataDir,
        profileRoot: path.join(process.cwd(), "profiles"),
        latestTaskCandidate: () => undefined,
        objectiveContractForState: () => ({
          acceptanceCriteria: ["Worker packet includes repo context."],
          allowedScope: ["Inspect the repo context packet."],
          disallowedScope: ["Do not modify unrelated behavior."],
          requiredChecks: [],
          proofExpectation: "Explain what packet context is present.",
        }),
        compactCloudExecutionContextForPacket: (context) => context as never,
        buildContextSources: (_state, _repoSkills, sharedRefs) => ({
          repoSharedMemoryScope: "repos/repo_abc123/shared",
          objectiveMemoryScope: `factory/objectives/${state.objectiveId}`,
          integrationMemoryScope: `factory/objectives/${state.objectiveId}/integration`,
          profileSkillRefs: profile.selectedSkills,
          repoSkillPaths: [],
          sharedArtifactRefs: sharedRefs,
        }),
        objectiveProfileArtifactPath: (objectiveId) => `/tmp/${objectiveId}.profile.json`,
        objectiveSkillSelectionArtifactPath: (objectiveId) => `/tmp/${objectiveId}.skills.json`,
        summarizeReceipt: () => "receipt",
        receiptTaskOrCandidateId: () => ({}),
        objectiveStream: (objectiveId) => objectiveId,
      }, state, task, "candidate_01", profile, undefined, []);

      expect(pack.memory.systemImprovement).toContain("Route repo-shared memory through the active repo key.");
      expect(pack.contextSources.sharedArtifactRefs.some((ref) => ref.ref === artifactPaths.jsonPath)).toBe(true);

      const summary = renderTaskContextSummary(pack);
      expect(summary).toContain("Repo-wide improvement signal:");
      expect(summary).toContain("Route repo-shared memory through the active repo key.");
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  it("does not leak Factory self-improvement guidance into unrelated target-repo investigations", async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "factory-task-packets-"));
    try {
      const artifactPaths = systemImprovementArtifactPaths(dataDir);
      await fs.mkdir(artifactPaths.root, { recursive: true });
      await fs.writeFile(
        artifactPaths.jsonPath,
        JSON.stringify({
          generatedAt: 1,
          healthStatus: "action_needed",
          auditSummary: {
            objectivesAudited: 6,
            weakObjectives: 3,
            strongObjectives: 3,
            topAnomalies: [{ category: "context_scope_leak", count: 2 }],
          },
          dstSummary: {
            streamCount: 10,
            integrityFailures: 0,
            replayFailures: 1,
            deterministicFailures: 0,
          },
          contextSummary: {
            runCount: 12,
            hardFailureCount: 2,
            compatibilityWarningCount: 1,
            replayFailures: 1,
            deterministicFailures: 0,
          },
          recommendations: [
            {
              summary: "Route repo-shared memory through the active repo key.",
              scope: "factory/context",
              confidence: "high",
              suggestedFix: "Replace global repo memory scopes with repo-keyed scopes in worker packets.",
              anomalyPatterns: ["cross_repo_memory_bleed"],
              successMetrics: [],
              acceptanceChecks: ["worker packets show repo-keyed shared memory"],
            },
          ],
        }),
      );
      await fs.writeFile(artifactPaths.textPath, "# Repo system improvement\n");

      const task: FactoryTaskRecord = {
        nodeId: "task_01",
        dependsOn: [],
        status: "running",
        taskId: "task_01",
        taskKind: "planned",
        title: "Inspect authentication routes",
        prompt: "Investigate the HTTP authentication routes and produce a compact table.",
        workerType: "codex",
        executionMode: "worktree",
        baseCommit: "HEAD",
        skillBundlePaths: [],
        contextRefs: [],
        artifactRefs: {},
        createdAt: 1,
      };
      const state: FactoryState = {
        ...initialFactoryState,
        objectiveId: "objective_test",
        title: "Investigate API authentication",
        prompt: "List auth-related HTTP routes with method, path, handler, middleware, and evidence.",
        objectiveMode: "investigation",
        severity: 1,
        profile: DEFAULT_FACTORY_OBJECTIVE_PROFILE,
        createdAt: 1,
        updatedAt: 1,
        workflow: {
          ...initialFactoryState.workflow,
          objectiveId: "objective_test",
          taskIds: [task.taskId],
          tasksById: {
            [task.taskId]: task,
          },
          updatedAt: 1,
        },
      };
      const profile = {
        ...DEFAULT_FACTORY_OBJECTIVE_PROFILE,
        rootProfileId: "software",
        rootProfileLabel: "Software Engineer",
      } as FactoryObjectiveProfileSnapshot;

      const pack = await buildFactoryTaskContextPack({
        runtime: {
          chain: async () => [],
        } as never,
        memoryTools: undefined,
        dataDir,
        profileRoot: path.join(process.cwd(), "profiles"),
        latestTaskCandidate: () => undefined,
        objectiveContractForState: () => ({
          acceptanceCriteria: ["Auth route table includes method, path, handler, middleware, and evidence."],
          allowedScope: ["Inspect source code."],
          disallowedScope: ["Do not modify repo behavior."],
          requiredChecks: [],
          proofExpectation: "Cite source file and line evidence.",
        }),
        compactCloudExecutionContextForPacket: (context) => context as never,
        buildContextSources: (_state, _repoSkills, sharedRefs) => ({
          repoSharedMemoryScope: "repos/comfy_api/shared",
          objectiveMemoryScope: `factory/objectives/${state.objectiveId}`,
          integrationMemoryScope: `factory/objectives/${state.objectiveId}/integration`,
          profileSkillRefs: profile.selectedSkills,
          repoSkillPaths: [],
          sharedArtifactRefs: sharedRefs,
        }),
        objectiveProfileArtifactPath: (objectiveId) => `/tmp/${objectiveId}.profile.json`,
        objectiveSkillSelectionArtifactPath: (objectiveId) => `/tmp/${objectiveId}.skills.json`,
        summarizeReceipt: () => "receipt",
        receiptTaskOrCandidateId: () => ({}),
        objectiveStream: (objectiveId) => objectiveId,
      }, state, task, "candidate_01", profile, undefined, []);

      expect(pack.memory.systemImprovement).toBeUndefined();
      expect(pack.memory.repoAudit).toBeUndefined();
      expect(pack.contextSources.sharedArtifactRefs.some((ref) => ref.ref === artifactPaths.jsonPath)).toBe(false);
      expect(renderTaskContextSummary(pack)).not.toContain("Repo-wide improvement signal:");
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });
});
