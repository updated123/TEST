import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const REMOTE_WORKSPACE_MARKER_SCHEMA_VERSION = 1;
export const REMOTE_PATCH_ENVELOPE_SCHEMA_VERSION = 1;
export const REMOTE_WORKSPACE_MARKER_RELATIVE_PATH = ".receipt/factory/remote-workspace.json";
export const REMOTE_PATCH_ENVELOPE_RELATIVE_PATH = ".receipt/factory/remote-patch-envelope.json";
export const REMOTE_PATCH_RELATIVE_PATH = ".receipt/factory/remote-patch.diff";

export type RemoteWorkspaceMarker = {
  readonly schemaVersion: 1;
  readonly workspaceId: string;
  readonly objectiveId?: string;
  readonly taskId?: string;
  readonly candidateId?: string;
  readonly baseCommit?: string;
  readonly remotePath: string;
  readonly initializedAt: number;
};

export type RemoteWorkspaceIdentity = {
  readonly workspaceId: string;
  readonly objectiveId?: string;
  readonly taskId?: string;
  readonly candidateId?: string;
  readonly baseCommit?: string;
};

export type RemotePatchEnvelope = {
  readonly schemaVersion: 1;
  readonly workspaceId: string;
  readonly objectiveId?: string;
  readonly taskId?: string;
  readonly candidateId?: string;
  readonly baseCommit?: string;
  readonly patchKind: "git-diff-binary";
  readonly patchSha256: string;
  readonly touchedFiles: ReadonlyArray<string>;
  readonly excludes: readonly [".receipt"];
  readonly generatedAt: number;
};

const optionalString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

export const sha256Hex = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export const buildRemoteWorkspaceMarker = (
  identity: RemoteWorkspaceIdentity & {
    readonly remotePath: string;
    readonly initializedAt?: number;
  },
): RemoteWorkspaceMarker => ({
  schemaVersion: REMOTE_WORKSPACE_MARKER_SCHEMA_VERSION,
  workspaceId: identity.workspaceId,
  ...(identity.objectiveId ? { objectiveId: identity.objectiveId } : {}),
  ...(identity.taskId ? { taskId: identity.taskId } : {}),
  ...(identity.candidateId ? { candidateId: identity.candidateId } : {}),
  ...(identity.baseCommit ? { baseCommit: identity.baseCommit } : {}),
  remotePath: identity.remotePath,
  initializedAt: identity.initializedAt ?? Date.now(),
});

export const parseRemoteWorkspaceMarker = (raw: string | undefined): RemoteWorkspaceMarker | undefined => {
  if (!raw?.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.schemaVersion !== REMOTE_WORKSPACE_MARKER_SCHEMA_VERSION) return undefined;
    const workspaceId = optionalString(parsed.workspaceId);
    const remotePath = optionalString(parsed.remotePath);
    const initializedAt = typeof parsed.initializedAt === "number" && Number.isFinite(parsed.initializedAt)
      ? parsed.initializedAt
      : undefined;
    if (!workspaceId || !remotePath || initializedAt === undefined) return undefined;
    return {
      schemaVersion: REMOTE_WORKSPACE_MARKER_SCHEMA_VERSION,
      workspaceId,
      ...(optionalString(parsed.objectiveId) ? { objectiveId: optionalString(parsed.objectiveId) } : {}),
      ...(optionalString(parsed.taskId) ? { taskId: optionalString(parsed.taskId) } : {}),
      ...(optionalString(parsed.candidateId) ? { candidateId: optionalString(parsed.candidateId) } : {}),
      ...(optionalString(parsed.baseCommit) ? { baseCommit: optionalString(parsed.baseCommit) } : {}),
      remotePath,
      initializedAt,
    };
  } catch {
    return undefined;
  }
};

export const remoteWorkspaceMarkerMatches = (
  marker: RemoteWorkspaceMarker | undefined,
  expected: RemoteWorkspaceIdentity & { readonly remotePath: string },
): boolean => {
  if (!marker) return false;
  if (marker.workspaceId !== expected.workspaceId) return false;
  if (marker.remotePath !== expected.remotePath) return false;
  if (expected.objectiveId && marker.objectiveId !== expected.objectiveId) return false;
  if (expected.taskId && marker.taskId !== expected.taskId) return false;
  if (expected.candidateId && marker.candidateId !== expected.candidateId) return false;
  if (expected.baseCommit && marker.baseCommit !== expected.baseCommit) return false;
  return true;
};

const normalizeTouchedFile = (file: string): string => file.replace(/\\/g, "/").replace(/^\.\/+/, "");

const safeRemoteWorkspaceSegment = (value: string): string =>
  value
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => Boolean(segment) && segment !== "." && segment !== "..")
    .join("-")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "workspace";

export const remoteWorkspacePathForIdentity = (
  remoteWorkspaceRoot: string,
  identity: Pick<RemoteWorkspaceIdentity, "workspaceId">,
): string => path.posix.join(
  remoteWorkspaceRoot,
  safeRemoteWorkspaceSegment(identity.workspaceId),
);

export const assertSafeTouchedFiles = (files: ReadonlyArray<string>): ReadonlyArray<string> => {
  const normalized = [...new Set(files.map((file) => normalizeTouchedFile(file).trim()).filter(Boolean))].sort();
  for (const file of normalized) {
    const segments = file.split("/");
    if (path.posix.isAbsolute(file) || segments.includes("..")) {
      throw new Error(`remote patch touched unsafe path: ${file}`);
    }
    if (file === ".receipt" || file.startsWith(".receipt/")) {
      throw new Error(`remote patch must not include Receipt operational path: ${file}`);
    }
  }
  return normalized;
};

export const buildRemotePatchEnvelope = (input: {
  readonly identity: RemoteWorkspaceIdentity;
  readonly patch: string;
  readonly touchedFiles: ReadonlyArray<string>;
  readonly generatedAt?: number;
}): RemotePatchEnvelope => ({
  schemaVersion: REMOTE_PATCH_ENVELOPE_SCHEMA_VERSION,
  workspaceId: input.identity.workspaceId,
  ...(input.identity.objectiveId ? { objectiveId: input.identity.objectiveId } : {}),
  ...(input.identity.taskId ? { taskId: input.identity.taskId } : {}),
  ...(input.identity.candidateId ? { candidateId: input.identity.candidateId } : {}),
  ...(input.identity.baseCommit ? { baseCommit: input.identity.baseCommit } : {}),
  patchKind: "git-diff-binary",
  patchSha256: sha256Hex(input.patch),
  touchedFiles: assertSafeTouchedFiles(input.touchedFiles),
  excludes: [".receipt"],
  generatedAt: input.generatedAt ?? Date.now(),
});

export const validateRemotePatchEnvelope = (envelope: RemotePatchEnvelope, patch: string): void => {
  if (envelope.schemaVersion !== REMOTE_PATCH_ENVELOPE_SCHEMA_VERSION) {
    throw new Error(`unsupported remote patch envelope schema: ${String(envelope.schemaVersion)}`);
  }
  if (envelope.patchKind !== "git-diff-binary") {
    throw new Error(`unsupported remote patch kind: ${String(envelope.patchKind)}`);
  }
  const actualHash = sha256Hex(patch);
  if (actualHash !== envelope.patchSha256) {
    throw new Error(`remote patch hash mismatch: expected ${envelope.patchSha256}, got ${actualHash}`);
  }
  assertSafeTouchedFiles(envelope.touchedFiles);
};

export const writeRemotePatchArtifacts = async (input: {
  readonly localWorkspacePath: string;
  readonly envelope: RemotePatchEnvelope;
  readonly patch: string;
}): Promise<{ readonly envelopePath: string; readonly patchPath: string }> => {
  const envelopePath = path.join(input.localWorkspacePath, REMOTE_PATCH_ENVELOPE_RELATIVE_PATH);
  const patchPath = path.join(input.localWorkspacePath, REMOTE_PATCH_RELATIVE_PATH);
  await fs.mkdir(path.dirname(envelopePath), { recursive: true });
  await Promise.all([
    fs.writeFile(envelopePath, JSON.stringify(input.envelope, null, 2), "utf-8"),
    fs.writeFile(patchPath, input.patch, "utf-8"),
  ]);
  return { envelopePath, patchPath };
};

export const applyRemotePatchToLocalWorkspace = async (input: {
  readonly localWorkspacePath: string;
  readonly envelope: RemotePatchEnvelope;
  readonly patch: string;
}): Promise<void> => {
  validateRemotePatchEnvelope(input.envelope, input.patch);
  const { patchPath } = await writeRemotePatchArtifacts(input);
  if (!input.patch.trim()) return;
  try {
    await execFileAsync("git", [
      "apply",
      "--check",
      "--3way",
      "--whitespace=nowarn",
      patchPath,
    ], {
      cwd: input.localWorkspacePath,
      encoding: "utf-8",
      maxBuffer: 16 * 1024 * 1024,
    });
    await execFileAsync("git", [
      "apply",
      "--3way",
      "--whitespace=nowarn",
      patchPath,
    ], {
      cwd: input.localWorkspacePath,
      encoding: "utf-8",
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`failed to apply remote workspace patch: ${message}`);
  }
};
