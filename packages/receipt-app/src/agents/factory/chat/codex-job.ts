import fs from "node:fs/promises";
import path from "node:path";

import { CodexControlSignalError, type CodexExecutor, type CodexRunControl, type CodexRunInput } from "../../../adapters/codex-executor";
import type { FactoryService } from "../../../services/factory-service";
import { factoryChatCodexArtifactPaths, readTextTail } from "../../../services/factory-codex-artifacts";
import { buildEvidenceBundle, writeAlignmentMarkdown } from "../../../services/factory-evidence-bundle";
import { readReceiptOpenAiApiKey } from "../../../services/receipt-openai-env";
import { issueReceiptConnectJwt, readReceiptConnectJwtSecret } from "../../../services/receipt-connect-auth-token";
import { resolveReceiptTenantContext } from "../../../server/tenant-context";
import { diffGitChangedSnapshots, gitChangedFileSnapshots, gitChangedFiles, asString, summarizeChildProgress } from "./input";

const DIRECT_CODEX_MUTATION_MESSAGE = "Direct Codex probes are read-only. This work needs code changes; create or react a Factory objective instead.";

const looksLikeReadOnlyMutationFailure = (message: string): boolean =>
  /\bread[- ]only\b|\bpermission denied\b|\bcannot write\b|\bwrite access\b|\bsandbox\b/i.test(message);

const receiptConnectGatewayUrlFromPayload = (
  payload: Record<string, unknown> | undefined,
): string | undefined =>
  asString(payload?.receiptConnectGatewayUrl)
    ?? asString(process.env.RECEIPT_CONNECT_GATEWAY_URL)
    ?? asString(process.env.RECEIPT_CONNECT_SERVER_URL)
    ?? asString(process.env.RECEIPT_PROXY_SERVER_URL);

const receiptConnectEnv = (input: {
  readonly payload?: Record<string, unknown>;
  readonly jobId: string;
}): NodeJS.ProcessEnv => {
  const userId = asString(input.payload?.userId);
  if (!userId) return {};

  const organizationId = asString(input.payload?.organizationId);
  const gatewayUrl = receiptConnectGatewayUrlFromPayload(input.payload);
  const env: NodeJS.ProcessEnv = {
    RECEIPT_CONNECT_USER_ID: userId,
  };

  if (gatewayUrl) env.RECEIPT_CONNECT_GATEWAY_URL = gatewayUrl;
  if (readReceiptConnectJwtSecret()) {
    env.RECEIPT_CONNECT_TOKEN = issueReceiptConnectJwt({
      userId,
      organizationId,
      sessionId: input.jobId,
    });
  }
  return env;
};

const openAiAuthEnv = async (input: {
  readonly dataDir: string;
  readonly repoRoot: string;
  readonly payload?: Record<string, unknown>;
}): Promise<NodeJS.ProcessEnv> => {
  const context = resolveReceiptTenantContext({
    repoRoot: input.repoRoot,
    legacyDataDir: input.dataDir,
    userId: asString(input.payload?.userId),
    organizationId: asString(input.payload?.organizationId),
  });
  const apiKey = await readReceiptOpenAiApiKey(context.dataDir);
  return apiKey ? { OPENAI_API_KEY: apiKey } : {};
};

const tail = (value: string | undefined, max = 400): string | undefined => {
  const text = value?.trim();
  if (!text) return undefined;
  return text.length <= max ? text : `…${text.slice(text.length - max)}`;
};

const normalizeGitPath = (value: string): string =>
  value.split(path.sep).join("/");

const isPathInManagedRoot = (filePath: string, repoRoot: string, managedRoot: string): boolean => {
  const relativeManagedRoot = normalizeGitPath(path.relative(repoRoot, managedRoot));
  if (
    !relativeManagedRoot
    || relativeManagedRoot === "."
    || relativeManagedRoot.startsWith("..")
    || path.isAbsolute(relativeManagedRoot)
  ) {
    return false;
  }
  const managedPrefix = `${relativeManagedRoot}/`;
  const normalized = normalizeGitPath(filePath);
  return normalized === relativeManagedRoot || normalized.startsWith(managedPrefix);
};

const filterManagedReceiptChanges = (
  changedFiles: ReadonlyArray<string>,
  repoRoot: string,
  dataDir: string,
  artifactRoot: string,
): ReadonlyArray<string> => {
  return changedFiles.filter((filePath) =>
    !isPathInManagedRoot(filePath, repoRoot, dataDir)
    && !isPathInManagedRoot(filePath, repoRoot, artifactRoot)
  );
};

export const runFactoryCodexJob = async (input: {
  readonly dataDir: string;
  readonly repoRoot: string;
  readonly jobId: string;
  readonly prompt: string;
  readonly executor: CodexExecutor;
  readonly timeoutMs?: number;
  readonly onProgress?: (update: Record<string, unknown>) => Promise<void>;
  readonly factoryService?: FactoryService;
  readonly payload?: Record<string, unknown>;
}, control?: CodexRunControl): Promise<Record<string, unknown>> => {
  const artifacts = factoryChatCodexArtifactPaths(input.dataDir, input.jobId);
  await fs.mkdir(artifacts.root, { recursive: true });
  const evidenceRoot = path.join(artifacts.root, "artifacts");
  await fs.mkdir(evidenceRoot, { recursive: true });
  const alignmentPath = await writeAlignmentMarkdown({
    rootDir: artifacts.root,
    goal: "Run the requested codex job and capture structured evidence for audit.",
    constraints: [
      "Preserve the existing execution behavior.",
      "Keep the bundle minimally populated even when the job ends blocked, failed, or canceled.",
      "Do not emit secrets into artifacts.",
    ],
    definitionOfDone: [
      "alignment.md exists for every run.",
      "evidence bundle is attached to the terminal job result.",
    ],
    assumptions: [
      "The execution harness may not always emit reusable script records.",
    ],
  });

  let renderedPrompt = input.prompt;
  let readOnly = input.payload?.readOnly === true || asString(input.payload?.mode) === "read_only_probe";
  let env: NodeJS.ProcessEnv | undefined;
  if (input.factoryService && input.payload) {
    const prepared = await input.factoryService.prepareDirectCodexProbePacket({
      jobId: input.jobId,
      prompt: input.prompt,
      profileId: asString(input.payload.profileId),
      objectiveId: asString(input.payload.objectiveId),
      parentRunId: asString(input.payload.parentRunId),
      parentStream: asString(input.payload.parentStream),
      stream: asString(input.payload.stream),
      supervisorSessionId: asString(input.payload.supervisorSessionId),
      readOnly,
    });
    renderedPrompt = prepared.renderedPrompt;
    readOnly = prepared.readOnly;
    env = prepared.env;
  } else {
    await fs.rm(artifacts.resultPath, { force: true });
  }
  env = {
    ...(env ?? {}),
    ...await openAiAuthEnv({
      dataDir: input.dataDir,
      repoRoot: input.repoRoot,
      payload: input.payload,
    }),
    ...receiptConnectEnv({
      payload: input.payload,
      jobId: input.jobId,
    }),
  };

  let progressStopped = false;
  let lastFingerprint = "";
  const emitProgress = async (): Promise<void> => {
    const [lastMessage, stdoutTail, stderrTail] = await Promise.all([
      readTextTail(artifacts.lastMessagePath, 400),
      readTextTail(artifacts.stdoutPath, 900),
      readTextTail(artifacts.stderrPath, 600),
    ]);
    const update = {
      worker: "codex",
      mode: readOnly ? "read_only_probe" : "workspace_write",
      readOnly,
      status: "running",
      progressAt: Date.now(),
      lastMessage,
      stdoutTail,
      stderrTail,
    };
    const next = {
      ...update,
      summary: summarizeChildProgress(update),
    };
    const fingerprint = JSON.stringify(next);
    if (fingerprint === lastFingerprint) return;
    lastFingerprint = fingerprint;
    await input.onProgress?.(next);
  };
  const progressLoop = (async () => {
    while (!progressStopped) {
      await emitProgress();
      await new Promise((resolve) => setTimeout(resolve, 900));
    }
  })();

  const writeResult = async (result: Record<string, unknown>): Promise<void> => {
    await fs.writeFile(artifacts.resultPath, JSON.stringify(result, null, 2), "utf-8");
  };

  let workspacePath = input.repoRoot;
  /**
   * Direct probes are frequently used for machine-context inspection such as
   * AWS CLI inventory. Codex's read-only/workspace-write sandboxes can block
   * outbound network access, so keep the read-only contract in Receipt instead:
   * pass a read-only mutation policy, snapshot repo dirtiness before/after, and
   * let the executor bypass sandbox inference.
   */
  let sandboxMode: CodexRunInput["sandboxMode"] = readOnly ? undefined : "workspace-write";
  let mutationPolicy: NonNullable<CodexRunInput["mutationPolicy"]> = readOnly ? "read_only_probe" : "workspace_edit";
  let initialChangedFileSnapshot = readOnly
    ? await gitChangedFileSnapshots(workspacePath)
    : undefined;

  const runExecutor = () => input.executor.run({
    prompt: renderedPrompt,
    workspacePath,
    promptPath: artifacts.promptPath,
    lastMessagePath: artifacts.lastMessagePath,
    stdoutPath: artifacts.stdoutPath,
    stderrPath: artifacts.stderrPath,
    timeoutMs: input.timeoutMs,
    env,
    sandboxMode,
    mutationPolicy,
    disableSandboxModeInference: readOnly,
  }, control);

  try {
    const result = await runExecutor();
    progressStopped = true;
    await progressLoop;
    await emitProgress();

    const [rawRepoChangedFiles, finalChangedFileSnapshot] = await Promise.all([
      gitChangedFiles(input.repoRoot),
      readOnly ? gitChangedFileSnapshots(workspacePath) : Promise.resolve(undefined),
    ]);
    const rawChangedFiles = readOnly && initialChangedFileSnapshot && finalChangedFileSnapshot
      ? diffGitChangedSnapshots(initialChangedFileSnapshot, finalChangedFileSnapshot)
      : rawRepoChangedFiles;
    const changedFiles = filterManagedReceiptChanges(rawChangedFiles, input.repoRoot, input.dataDir, artifacts.root);
    const repoChangedFiles = filterManagedReceiptChanges(rawRepoChangedFiles, input.repoRoot, input.dataDir, artifacts.root);
    if (readOnly && changedFiles.length > 0) {
      const evidenceBundle = await buildEvidenceBundle({
        objectiveId: typeof input.payload?.objectiveId === "string" ? input.payload.objectiveId : input.jobId,
        taskId: typeof input.payload?.taskId === "string" ? input.payload.taskId : input.jobId,
        candidateId: typeof input.payload?.candidateId === "string" ? input.payload.candidateId : input.jobId,
        planSummary: "Structured evidence for codex job execution.",
        alignment: {
          verdict: "aligned",
          satisfied: ["alignment.md emitted", "terminal result captured"],
          missing: [],
          outOfScope: [],
          rationale: "The job completed in read-only failure mode with evidence attached.",
        },
        completion: {
          changed: changedFiles,
          proof: [alignmentPath, artifacts.resultPath],
          remaining: [],
        },
        scriptsRun: [],
        artifactPaths: [
          { label: "prompt", path: artifacts.promptPath },
          { label: "last message", path: artifacts.lastMessagePath },
          { label: "stdout", path: artifacts.stdoutPath },
          { label: "stderr", path: artifacts.stderrPath },
        ],
        links: [],
      });
      const failed = {
        status: "failed",
        worker: "codex",
        mode: "read_only_probe",
        readOnly: true,
        summary: DIRECT_CODEX_MUTATION_MESSAGE,
        lastMessage: asString(result.lastMessage),
        stdoutTail: tail(result.stdout),
        stderrTail: tail(result.stderr),
        ...(typeof result.tokensUsed === "number" ? { tokensUsed: result.tokensUsed } : {}),
        changedFiles,
        ...(readOnly ? { repoChangedFiles } : {}),
        artifacts,
        evidence_attached: true,
        alignment_reported: true,
        evidenceBundle,
      };
      await writeResult(failed);
      throw new Error(DIRECT_CODEX_MUTATION_MESSAGE);
    }

    const evidenceBundle = await buildEvidenceBundle({
      objectiveId: typeof input.payload?.objectiveId === "string" ? input.payload.objectiveId : input.jobId,
      taskId: typeof input.payload?.taskId === "string" ? input.payload.taskId : input.jobId,
      candidateId: typeof input.payload?.candidateId === "string" ? input.payload.candidateId : input.jobId,
      planSummary: "Structured evidence for codex job execution.",
      alignment: {
        verdict: "aligned",
        satisfied: ["alignment.md emitted", "terminal result captured"],
        missing: [],
        outOfScope: [],
        rationale: "The job completed with evidence attached.",
      },
      completion: {
        changed: changedFiles,
        proof: [alignmentPath, artifacts.resultPath],
        remaining: [],
      },
      scriptsRun: [],
      artifactPaths: [
        { label: "prompt", path: artifacts.promptPath },
        { label: "last message", path: artifacts.lastMessagePath },
        { label: "stdout", path: artifacts.stdoutPath },
        { label: "stderr", path: artifacts.stderrPath },
      ],
      links: [],
    });
    const completed = {
      status: "completed",
      worker: "codex",
      mode: readOnly ? "read_only_probe" : "workspace_write",
      readOnly,
      summary: asString(result.lastMessage) ?? "Codex completed.",
      lastMessage: asString(result.lastMessage),
      stdoutTail: tail(result.stdout),
      stderrTail: tail(result.stderr),
      ...(typeof result.tokensUsed === "number" ? { tokensUsed: result.tokensUsed } : {}),
      changedFiles,
      ...(readOnly ? { repoChangedFiles } : {}),
      artifacts,
      evidence_attached: true,
      alignment_reported: true,
      evidenceBundle,
    };
    await writeResult(completed);
    return completed;
  } catch (err) {
    progressStopped = true;
    await progressLoop;
    await emitProgress();

    if (err instanceof CodexControlSignalError && err.signal.kind === "restart") {
      throw err;
    }

    const [lastMessage, stdoutTail, stderrTail, rawRepoChangedFiles, finalChangedFileSnapshot] = await Promise.all([
      readTextTail(artifacts.lastMessagePath, 400),
      readTextTail(artifacts.stdoutPath, 900),
      readTextTail(artifacts.stderrPath, 600),
      gitChangedFiles(input.repoRoot),
      readOnly ? gitChangedFileSnapshots(workspacePath) : Promise.resolve(undefined),
    ]);
    const rawChangedFiles = readOnly && initialChangedFileSnapshot && finalChangedFileSnapshot
      ? diffGitChangedSnapshots(initialChangedFileSnapshot, finalChangedFileSnapshot)
      : rawRepoChangedFiles;
    const changedFiles = filterManagedReceiptChanges(rawChangedFiles, input.repoRoot, input.dataDir, artifacts.root);
    const repoChangedFiles = filterManagedReceiptChanges(rawRepoChangedFiles, input.repoRoot, input.dataDir, artifacts.root);
    const rawMessage = err instanceof Error ? err.message : String(err);
    const message = readOnly && (changedFiles.length > 0 || looksLikeReadOnlyMutationFailure(rawMessage))
      ? DIRECT_CODEX_MUTATION_MESSAGE
      : rawMessage;
    await writeResult({
      status: "failed",
      worker: "codex",
      mode: readOnly ? "read_only_probe" : "workspace_write",
      readOnly,
      summary: message,
      lastMessage,
      stdoutTail,
      stderrTail,
      changedFiles,
      ...(readOnly ? { repoChangedFiles } : {}),
      artifacts,
      evidence_attached: true,
      alignment_reported: true,
      evidenceBundle: await buildEvidenceBundle({
        objectiveId: typeof input.payload?.objectiveId === "string" ? input.payload.objectiveId : input.jobId,
        taskId: typeof input.payload?.taskId === "string" ? input.payload.taskId : input.jobId,
        candidateId: typeof input.payload?.candidateId === "string" ? input.payload.candidateId : input.jobId,
        planSummary: "Structured evidence for codex job execution.",
        alignment: {
          verdict: "uncertain",
          satisfied: ["alignment.md emitted", "terminal result captured"],
          missing: [],
          outOfScope: [],
          rationale: "The job failed and was captured as minimally populated evidence.",
        },
        completion: {
          changed: changedFiles,
          proof: [alignmentPath],
          remaining: [],
        },
        scriptsRun: [],
        artifactPaths: [
          { label: "prompt", path: artifacts.promptPath },
          { label: "last message", path: artifacts.lastMessagePath },
          { label: "stdout", path: artifacts.stdoutPath },
          { label: "stderr", path: artifacts.stderrPath },
        ],
        links: [],
      }),
    });
    throw new Error(message);
  } finally {
    // no-op
  }
};
