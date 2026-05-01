import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import type {
  CodexRunControl,
  CodexRunInput,
  CodexRunResult,
} from "../../adapters/codex-executor";
import { codexApiKeyAuthFileContent, progressFromCodexJsonEvent } from "../../adapters/codex-executor";
import type {
  FactoryCheckResult,
  FactoryComputerLeaseRecord,
} from "../../modules/factory";
import {
  FactoryComputerAcquireError,
  FactoryComputerCapabilityError,
  FactoryComputerExecutionUnavailableError,
  FactoryComputerSyncError,
  type FactoryAuthProjection,
  type FactoryAuthProjector,
  type FactoryComputerBackend,
  type FactoryComputerCapabilitySnapshot,
  type FactoryComputerExecOptions,
  type FactoryComputerExecResult,
  type FactoryComputerLease,
  type FactoryComputerLeaseHandle,
  type FactoryWorkspaceIdentity,
  type FactoryWorkspaceTransport,
} from "./computer";
import type { FactoryExecutionBackend } from "./execution-backend";
import {
  REMOTE_WORKSPACE_MARKER_RELATIVE_PATH,
  applyRemotePatchToLocalWorkspace,
  buildRemotePatchEnvelope,
  buildRemoteWorkspaceMarker,
  parseRemoteWorkspaceMarker,
  remoteWorkspacePathForIdentity,
  remoteWorkspaceMarkerMatches,
} from "./workspace-reconciliation";
import {
  emitFactoryJobProgress,
  factoryProgressFromCodexUpdate,
} from "./live-progress";

const execFileAsync = promisify(execFile);

const DEFAULT_LIMACTL_BIN = "limactl";
const DEFAULT_LIMA_TEMPLATE_VERSION = "receipt-factory-v2";
const DEFAULT_REMOTE_HOME = "/home/lima";
const DEFAULT_TEMPLATE_DISK_GB = 30;
const DEFAULT_TEMPLATE_MEMORY_GB = 8;
const DEFAULT_TEMPLATE_CPUS = 4;
const DEFAULT_LIMA_BOOT_TIMEOUT_MS = 120_000;
const GUEST_SETUP_SCRIPT_URL = new URL("../../../../../scripts/factory-lima-guest-setup.sh", import.meta.url);

const AWS_AUTH_ENV_KEYS = [
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_SECURITY_TOKEN",
  "AWS_PROFILE",
  "AWS_DEFAULT_PROFILE",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_CA_BUNDLE",
  "AWS_EC2_METADATA_DISABLED",
  "AWS_ROLE_ARN",
  "AWS_ROLE_SESSION_NAME",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
].filter(Boolean);

const GENERAL_AUTH_ENV_KEYS = [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "OPENAI_API_BASE",
  "OPENAI_ORGANIZATION",
  "OPENAI_ORG_ID",
  "OPENAI_PROJECT",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_HOST",
  "OPENAI_MODEL",
  "RECEIPT_FACTORY_CHAT_MODEL",
  "RECEIPT_FACTORY_OBJECTIVE_ID",
  "RECEIPT_FACTORY_TASK_ID",
  "RECEIPT_FACTORY_CANDIDATE_ID",
].filter(Boolean);

const REMOTE_AUTH_ENV_KEYS = [
  ...GENERAL_AUTH_ENV_KEYS,
  ...AWS_AUTH_ENV_KEYS,
].filter(Boolean);

const AWS_HOST_PATH_ENV_KEYS = new Set([
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AWS_CA_BUNDLE",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
]);

const REMOTE_AMBIENT_ENV_KEYS = [
  ...GENERAL_AUTH_ENV_KEYS,
  ...AWS_AUTH_ENV_KEYS.filter((key) => !AWS_HOST_PATH_ENV_KEYS.has(key)),
].filter(Boolean);

type FactoryLimaConfig = {
  readonly bin: string;
  readonly templateName: string;
  readonly templateVersion: string;
  readonly remoteHomeOverride?: string;
  readonly remoteWorkspaceRootOverride?: string;
  readonly templateDiskGb: number;
  readonly templateMemoryGb: number;
  readonly templateCpus: number;
  readonly bootTimeoutMs: number;
  readonly remotePathOverride?: string;
  readonly repoRoot?: string;
};

const defaultLimaConfig = (repoRoot?: string): FactoryLimaConfig => ({
  ...(() => {
    const bin = process.env.RECEIPT_LIMACTL_BIN?.trim() || DEFAULT_LIMACTL_BIN;
    const templateVersion =
      process.env.RECEIPT_LIMA_TEMPLATE_VERSION?.trim() || DEFAULT_LIMA_TEMPLATE_VERSION;
    const templateName =
      process.env.RECEIPT_LIMA_TEMPLATE_NAME?.trim() || templateVersion;
    const remoteHomeOverride =
      maybeString(process.env.RECEIPT_LIMA_REMOTE_HOME) ?? undefined;
    const remoteWorkspaceRootOverride =
      maybeString(process.env.RECEIPT_LIMA_REMOTE_WORKSPACE_ROOT) ?? undefined;
    const templateDiskGb = Math.max(
      10,
      Number(process.env.RECEIPT_LIMA_TEMPLATE_DISK_GB ?? DEFAULT_TEMPLATE_DISK_GB),
    );
    const templateMemoryGb = Math.max(
      2,
      Number(process.env.RECEIPT_LIMA_TEMPLATE_MEMORY_GB ?? DEFAULT_TEMPLATE_MEMORY_GB),
    );
    const templateCpus = Math.max(
      1,
      Number(process.env.RECEIPT_LIMA_TEMPLATE_CPUS ?? DEFAULT_TEMPLATE_CPUS),
    );
    const bootTimeoutMs = Math.max(
      10_000,
      Number(process.env.RECEIPT_LIMA_BOOT_TIMEOUT_MS ?? DEFAULT_LIMA_BOOT_TIMEOUT_MS),
    );
    const remotePathOverride =
      maybeString(process.env.RECEIPT_LIMA_REMOTE_PATH) ?? undefined;
    return {
      bin,
      templateName,
      templateVersion,
      remoteHomeOverride,
      remoteWorkspaceRootOverride,
      templateDiskGb,
      templateMemoryGb,
      templateCpus,
      bootTimeoutMs,
      remotePathOverride,
      repoRoot,
    };
  })(),
});

const shellQuote = (value: string): string =>
  `'${value.replace(/'/g, `'\\''`)}'`;

const redactSensitiveCommand = (command: string): string => {
  let redacted = command;
  for (const key of REMOTE_AUTH_ENV_KEYS) {
    redacted = redacted
      .replace(new RegExp(`(${key}=)'[^']*'`, "g"), "$1'[redacted]'")
      .replace(new RegExp(`(${key}=)"[^"]*"`, "g"), "$1\"[redacted]\"")
      .replace(new RegExp(`(${key}=)\\S+`, "g"), "$1[redacted]");
  }
  return redacted
    .replace(/sk-[A-Za-z0-9_-]+/g, "sk-[redacted]")
    .replace(/gh[oprsu]_[A-Za-z0-9_]+/g, "gh_[redacted]");
};

const maybeString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

const isMissingExecutableMessage = (message: string): boolean =>
  message.includes("ENOENT") || message.includes("Executable not found");

const sanitizeComputerId = (objectiveId: string): string =>
  `receipt-${objectiveId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "objective"}`;

const commandDataDirForRemoteWorkspace = (remoteWorkspacePath: string): string =>
  path.posix.join(remoteWorkspacePath, ".receipt", "command-data");

const isolatedCodexHomeForRemoteWorkspace = (
  remoteWorkspacePath: string,
  remoteHome: string,
): string =>
  path.posix.join(remoteHome, ".receipt", "codex-home-runtime", path.posix.basename(remoteWorkspacePath));

const remoteTempRootForWorkspace = (remoteWorkspacePath: string): string =>
  path.posix.join(path.posix.dirname(remoteWorkspacePath), ".receipt-factory-runtime");

const remoteHomeForWorkspace = (remoteWorkspacePath: string): string =>
  path.posix.dirname(path.posix.dirname(remoteWorkspacePath));

const defaultRemotePathForHome = (remoteHome: string): string =>
  [
    path.posix.join(remoteHome, ".bun", "bin"),
    path.posix.join(remoteHome, ".local", "bin"),
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ].join(":");

const resolveRemotePath = (
  remoteHome: string,
  remotePathOverride?: string,
): string => remotePathOverride ?? defaultRemotePathForHome(remoteHome);

const createTempTarPath = async (prefix: string): Promise<string> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
  return path.join(dir, "workspace.tar");
};

const createTempDir = async (prefix: string): Promise<string> =>
  fs.mkdtemp(path.join(os.tmpdir(), `${prefix}-`));

// Factory computer workspaces need source, prompts, and lightweight Receipt
// metadata. Runtime state and dependency folders can be hundreds of megabytes
// in this repo and are regenerated or unavailable in the guest anyway, so
// excluding them keeps the Lima lane from spending minutes packaging local
// artifacts before the remote command starts.
const WORKSPACE_TAR_EXCLUDES = [
  ".git",
  "node_modules",
  "*/node_modules",
  ".receipt/data",
  ".receipt/data/*",
  ".turbo",
  "*/.turbo",
  "dist",
  "*/dist",
  ".next",
  "*/.next",
  "._*",
  "*/._*",
] as const;

const tarExcludeArgs = (
  excludes: ReadonlyArray<string> = WORKSPACE_TAR_EXCLUDES,
): ReadonlyArray<string> =>
  excludes.flatMap((pattern) => [`--exclude=${pattern}`]);

type PortableGitMetadata = {
  readonly branchName?: string;
  readonly remotes: ReadonlyArray<{
    readonly name: string;
    readonly fetchUrl?: string;
    readonly pushUrl?: string;
  }>;
};

const detectPortableGitMetadata = async (
  workspacePath: string,
): Promise<PortableGitMetadata | undefined> => {
  try {
    const { stdout: isWorkTree } = await execFileAsync("git", [
      "-C",
      workspacePath,
      "rev-parse",
      "--is-inside-work-tree",
    ], {
      encoding: "utf-8",
      maxBuffer: 1024 * 1024,
    });
    if (isWorkTree.trim() !== "true") return undefined;
  } catch {
    return undefined;
  }

  const [{ stdout: branchStdout }, { stdout: remotesStdout }] = await Promise.all([
    execFileAsync("git", [
      "-C",
      workspacePath,
      "branch",
      "--show-current",
    ], {
      encoding: "utf-8",
      maxBuffer: 1024 * 1024,
    }).catch(() => ({ stdout: "" })),
    execFileAsync("git", [
      "-C",
      workspacePath,
      "remote",
      "-v",
    ], {
      encoding: "utf-8",
      maxBuffer: 1024 * 1024,
    }).catch(() => ({ stdout: "" })),
  ]);

  const remotes = new Map<string, { name: string; fetchUrl?: string; pushUrl?: string }>();
  for (const line of remotesStdout.split(/\r?\n/)) {
    const match = line.trim().match(/^(\S+)\s+(\S+)\s+\((fetch|push)\)$/);
    if (!match) continue;
    const [, name, url, kind] = match;
    const current = remotes.get(name) ?? { name };
    if (kind === "fetch" && !current.fetchUrl) current.fetchUrl = url;
    if (kind === "push" && !current.pushUrl) current.pushUrl = url;
    remotes.set(name, current);
  }

  return {
    branchName: maybeString(branchStdout),
    remotes: [...remotes.values()],
  };
};

const removeDirectoryContentsExcept = async (
  dirPath: string,
  preserveNames: ReadonlySet<string>,
): Promise<void> => {
  const entries = await fs.readdir(dirPath, { withFileTypes: true }).catch(() => []);
  await Promise.all(entries
    .filter((entry) => !preserveNames.has(entry.name))
    .map((entry) => fs.rm(path.join(dirPath, entry.name), { recursive: true, force: true })));
};

const copyWorkspaceContentsWithoutGit = async (
  workspacePath: string,
  destPath: string,
): Promise<void> => {
  const excludes = tarExcludeArgs().map(shellQuote).join(" ");
  await execFileAsync("/bin/sh", [
    "-lc",
    `tar ${excludes} -C ${shellQuote(workspacePath)} -cf - . | tar -xf - -C ${shellQuote(destPath)}`,
  ], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  });
};

const configurePortableGitRepo = async (
  repoPath: string,
  metadata: PortableGitMetadata,
): Promise<void> => {
  const { stdout: existingStdout } = await execFileAsync("git", [
    "-C",
    repoPath,
    "remote",
  ], {
    encoding: "utf-8",
    maxBuffer: 1024 * 1024,
  }).catch(() => ({ stdout: "" }));
  for (const name of existingStdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)) {
    await execFileAsync("git", ["-C", repoPath, "remote", "remove", name], {
      encoding: "utf-8",
      maxBuffer: 1024 * 1024,
    }).catch(() => undefined);
  }
  for (const remote of metadata.remotes) {
    const primaryUrl = remote.fetchUrl ?? remote.pushUrl;
    if (!primaryUrl) continue;
    await execFileAsync("git", ["-C", repoPath, "remote", "add", remote.name, primaryUrl], {
      encoding: "utf-8",
      maxBuffer: 1024 * 1024,
    });
    if (remote.pushUrl && remote.pushUrl !== primaryUrl) {
      await execFileAsync("git", [
        "-C",
        repoPath,
        "remote",
        "set-url",
        "--push",
        remote.name,
        remote.pushUrl,
      ], {
        encoding: "utf-8",
        maxBuffer: 1024 * 1024,
      });
    }
  }
  if (metadata.branchName) {
    await execFileAsync("git", [
      "-C",
      repoPath,
      "checkout",
      "-B",
      metadata.branchName,
      "HEAD",
    ], {
      encoding: "utf-8",
      maxBuffer: 16 * 1024 * 1024,
    }).catch(() => undefined);
  }
};

const createPortableGitWorkspace = async (
  workspacePath: string,
): Promise<string | undefined> => {
  const metadata = await detectPortableGitMetadata(workspacePath);
  if (!metadata) return undefined;
  const stagingDir = await createTempDir("receipt-lima-git");
  try {
    await execFileAsync("git", [
      "clone",
      "--quiet",
      "--no-hardlinks",
      workspacePath,
      stagingDir,
    ], {
      encoding: "utf-8",
      maxBuffer: 64 * 1024 * 1024,
    });
    await removeDirectoryContentsExcept(stagingDir, new Set([".git"]));
    await copyWorkspaceContentsWithoutGit(workspacePath, stagingDir);
    await configurePortableGitRepo(stagingDir, metadata);
    return stagingDir;
  } catch (error) {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    throw new FactoryComputerAcquireError(
      `Failed to prepare a portable git workspace for ${workspacePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

const createWorkspaceTar = async (
  workspacePath: string,
  tarPath: string,
  opts: {
    readonly includeGit?: boolean;
  } = {},
): Promise<void> => {
  const portableGitWorkspace = opts.includeGit ? await createPortableGitWorkspace(workspacePath) : undefined;
  const tarSource = portableGitWorkspace ?? workspacePath;
  const args = [
    ...tarExcludeArgs(opts.includeGit ? WORKSPACE_TAR_EXCLUDES.filter((pattern) => pattern !== ".git") : WORKSPACE_TAR_EXCLUDES),
    "-C",
    tarSource,
    "-chf",
    tarPath,
    ".",
  ];
  try {
    await execFileAsync("tar", args, {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
      encoding: "utf-8",
      maxBuffer: 32 * 1024 * 1024,
    });
  } finally {
    if (portableGitWorkspace) {
      await fs.rm(portableGitWorkspace, { recursive: true, force: true }).catch(() => undefined);
    }
  }
};

const ensurePathWithinWorkspace = (
  workspacePath: string,
  targetPath: string | undefined,
  label: string,
): string | undefined => {
  const trimmed = targetPath?.trim();
  if (!trimmed) return undefined;
  const relative = path.relative(workspacePath, trimmed);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    return relative;
  }
  throw new FactoryComputerCapabilityError(`${label} must remain inside the task workspace for computer execution`);
};

const localToRemotePath = (
  localWorkspacePath: string,
  remoteWorkspacePath: string,
  localPath: string | undefined,
  label: string,
): string | undefined => {
  const relative = ensurePathWithinWorkspace(localWorkspacePath, localPath, label);
  if (!relative) return undefined;
  return path.posix.join(
    remoteWorkspacePath,
    relative.split(path.sep).join(path.posix.sep),
  );
};

const workspaceIdForLocalPath = (localWorkspacePath: string): string =>
  path.basename(path.resolve(localWorkspacePath));

const readLocalWorkspaceHead = async (localWorkspacePath: string): Promise<string | undefined> => {
  try {
    const { stdout } = await execFileAsync("git", [
      "-C",
      localWorkspacePath,
      "rev-parse",
      "HEAD",
    ], {
      encoding: "utf-8",
      maxBuffer: 1024 * 1024,
    });
    return maybeString(stdout);
  } catch {
    return undefined;
  }
};

const workspaceIdentityForCodexInput = async (
  input: CodexRunInput,
  fallbackObjectiveId: string,
): Promise<FactoryWorkspaceIdentity> => {
  const baseCommit = await readLocalWorkspaceHead(input.workspacePath);
  return {
    workspaceId: workspaceIdForLocalPath(input.workspacePath),
    objectiveId: input.objectiveId ?? fallbackObjectiveId,
    ...(input.taskId ? { taskId: input.taskId } : {}),
    ...(input.candidateId ? { candidateId: input.candidateId } : {}),
    ...(baseCommit ? { baseCommit } : {}),
  };
};

const workspaceIdentityForPath = async (
  localWorkspacePath: string,
  fallbackObjectiveId: string,
): Promise<FactoryWorkspaceIdentity> => {
  const baseCommit = await readLocalWorkspaceHead(localWorkspacePath);
  return {
    workspaceId: workspaceIdForLocalPath(localWorkspacePath),
    objectiveId: fallbackObjectiveId,
    ...(baseCommit ? { baseCommit } : {}),
  };
};

const clipTail = (value: string, maxChars = 800): string =>
  value.length <= maxChars ? value : value.slice(-maxChars);

const wrapCommandWithEnv = (
  command: string,
  env?: Readonly<Record<string, string>>,
): string => {
  if (!env || Object.keys(env).length === 0) return command;
  const exports = Object.entries(env)
    .filter(([, value]) => typeof value === "string")
    .map(([key, value]) => `${key}=${shellQuote(value)}`);
  if (exports.length === 0) return command;
  return `export ${exports.join(" ")}; ${command}`;
};

const readTextIfExists = async (filePath: string): Promise<string | undefined> => {
  try {
    return await fs.readFile(filePath, "utf-8");
  } catch {
    return undefined;
  }
};

const hostCodexHomePath = (...segments: ReadonlyArray<string>): string =>
  path.join(os.homedir(), ".codex", ...segments);

const hostGhConfigPath = (...segments: ReadonlyArray<string>): string =>
  path.join(os.homedir(), ".config", "gh", ...segments);

const hostAwsPath = (...segments: ReadonlyArray<string>): string =>
  path.join(os.homedir(), ".aws", ...segments);

type FactoryAuthProjectionFragment = {
  readonly id: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly postApplyCommands?: ReadonlyArray<string>;
  readonly files?: ReadonlyArray<{
    readonly path: string;
    readonly content: string;
    readonly sensitive?: boolean;
  }>;
  readonly fingerprintParts?: ReadonlyArray<string>;
};

const resetLogFile = async (filePath: string): Promise<void> => {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, "", "utf-8");
};

const listLimaInstances = async (bin: string): Promise<ReadonlyArray<string>> => {
  try {
    const { stdout } = await execFileAsync(bin, ["list", "-q"], {
      env: process.env,
      encoding: "utf-8",
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isMissingExecutableMessage(message)) {
      throw new FactoryComputerExecutionUnavailableError(
        `Lima CLI '${bin}' was not found`,
      );
    }
    throw new FactoryComputerAcquireError(`Failed to list Lima instances: ${message}`);
  }
};

const readRemoteHome = async (bin: string, instanceName: string): Promise<string> => {
  try {
    const { stdout } = await execFileAsync(bin, [
      "shell",
      instanceName,
      "sh",
      "-lc",
      "printf %s \"$HOME\"",
    ], {
      env: process.env,
      encoding: "utf-8",
      maxBuffer: 1024 * 1024,
    });
    const home = stdout.trim();
    if (!home) throw new Error("empty HOME");
    return home;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new FactoryComputerAcquireError(`Failed to detect the Lima guest home for '${instanceName}': ${message}`);
  }
};

const readRemoteTemplateVersion = async (
  bin: string,
  instanceName: string,
): Promise<string | undefined> => {
  try {
    const { stdout } = await execFileAsync(bin, [
      "shell",
      instanceName,
      "sh",
      "-lc",
      "cat ~/.receipt/factory-template-version 2>/dev/null || true",
    ], {
      env: process.env,
      encoding: "utf-8",
      maxBuffer: 1024 * 1024,
    });
    const version = stdout.trim();
    return version.length > 0 ? version : undefined;
  } catch {
    return undefined;
  }
};

const runLimaSetupScript = async (
  bin: string,
  instanceName: string,
  script: string,
  envVars?: Readonly<Record<string, string>>,
): Promise<void> => {
  const prefix = envVars && Object.keys(envVars).length > 0
    ? `env ${Object.entries(envVars).map(([key, value]) => `${key}=${shellQuote(value)}`).join(" ")} bash -l`
    : "bash -l";
  await new Promise<void>((resolve, reject) => {
    const child = spawn(bin, [
      "shell",
      instanceName,
      "sh",
      "-lc",
      prefix,
    ], {
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf-8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => reject(error));
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new FactoryComputerAcquireError(
        `Lima setup script failed for ${instanceName}: ${clipTail(stderr || `exit ${code}`)}`,
      ));
    });
    child.stdin.end(script);
  });
};

const readReceiptLimaGuestSetupScript = async (): Promise<string> =>
  fs.readFile(GUEST_SETUP_SCRIPT_URL, "utf-8");

const buildRemoteEnv = (input: {
  readonly localEnv?: NodeJS.ProcessEnv | Readonly<Record<string, string>>;
  readonly projectedEnv?: Readonly<Record<string, string>>;
  readonly remoteWorkspacePath: string;
  readonly remoteHome: string;
  readonly includeCodexHome: boolean;
  readonly remotePath: string;
}): Readonly<Record<string, string>> => {
  const localEnv = input.localEnv ?? process.env;
  const projectedEnv = input.projectedEnv ?? {};
  const remoteDataDir = commandDataDirForRemoteWorkspace(input.remoteWorkspacePath);
  const ambientAuthEnv = REMOTE_AMBIENT_ENV_KEYS.reduce<Record<string, string>>((acc, key) => {
    const value = maybeString(localEnv[key]);
    if (value) acc[key] = value;
    return acc;
  }, {});
  const env: Record<string, string> = {
    ...ambientAuthEnv,
    ...projectedEnv,
    DATA_DIR: remoteDataDir,
    RECEIPT_DATA_DIR: remoteDataDir,
    HOME: input.remoteHome,
    PATH: [
      path.posix.join(input.remoteWorkspacePath, ".receipt", "bin"),
      path.posix.join(input.remoteWorkspacePath, "node_modules", ".bin"),
      input.remotePath,
    ].join(":"),
  };
  if (input.includeCodexHome) {
    env.CODEX_HOME = isolatedCodexHomeForRemoteWorkspace(
      input.remoteWorkspacePath,
      input.remoteHome,
    );
  }
  return env;
};

const buildRemoteCodexCommand = (input: {
  readonly codexInput: CodexRunInput;
  readonly remoteWorkspacePath: string;
  readonly remotePromptPath: string;
  readonly remoteLastMessagePath: string;
  readonly remoteOutputSchemaPath?: string;
  readonly remoteCommandDataDir: string;
  readonly remoteHome: string;
}): string => {
  const initialSandboxMode = input.codexInput.sandboxMode
    ?? (!input.codexInput.disableSandboxModeInference
      && input.codexInput.mutationPolicy === "read_only_probe"
      ? "read-only"
      : undefined);
  const args = [
    "codex",
    "-a",
    "never",
    "exec",
    ...(input.codexInput.model ? ["-m", input.codexInput.model] : []),
    "-c",
    `model_reasoning_effort=${JSON.stringify(input.codexInput.reasoningEffort ?? "medium")}`,
    "--cd",
    input.remoteWorkspacePath,
    ...(initialSandboxMode
      ? ["--sandbox", initialSandboxMode]
      : ["--dangerously-bypass-approvals-and-sandbox"]),
    "--skip-git-repo-check",
    "--color",
    "never",
    ...(input.codexInput.jsonOutput ? ["--json"] : []),
    "--output-last-message",
    input.remoteLastMessagePath,
    ...(input.remoteOutputSchemaPath
      ? ["--output-schema", input.remoteOutputSchemaPath]
      : []),
    "-",
  ];
  const codeHome = isolatedCodexHomeForRemoteWorkspace(
    input.remoteWorkspacePath,
    input.remoteHome,
  );
  return [
    `mkdir -p ${shellQuote(path.posix.dirname(input.remoteLastMessagePath))}`,
    `mkdir -p ${shellQuote(input.remoteCommandDataDir)}`,
    input.codexInput.isolateCodexHome
      ? [
          `rm -rf ${shellQuote(path.posix.join(codeHome, "skills"))}`,
          `mkdir -p ${shellQuote(path.posix.join(codeHome, "skills"))}`,
          `mkdir -p ${shellQuote(path.posix.join(codeHome, "skills", ".system"))}`,
        ].join("; ")
      : "",
    `${args.map(shellQuote).join(" ")} < ${shellQuote(input.remotePromptPath)}`,
  ].filter(Boolean).join("; ");
};

const readHostGitConfig = async (): Promise<{
  readonly userName?: string;
  readonly userEmail?: string;
}> => {
  const readConfig = async (key: string): Promise<string | undefined> => {
    try {
      const { stdout } = await execFileAsync("git", ["config", "--global", "--get", key], {
        env: process.env,
        encoding: "utf-8",
        maxBuffer: 1024 * 1024,
      });
      const value = stdout.trim();
      return value.length > 0 ? value : undefined;
    } catch {
      return undefined;
    }
  };
  const [userName, userEmail] = await Promise.all([
    readConfig("user.name"),
    readConfig("user.email"),
  ]);
  return { userName, userEmail };
};

const readHostCodexProfile = async (): Promise<{
  readonly fragment: FactoryAuthProjectionFragment;
}> => {
  const hostAuthJson = await readTextIfExists(hostCodexHomePath("auth.json"));
  const openAiApiKey = maybeString(process.env.OPENAI_API_KEY);
  const apiKeyAuthJson = !hostAuthJson && openAiApiKey
    ? codexApiKeyAuthFileContent(openAiApiKey)
    : undefined;
  const authJson = hostAuthJson || apiKeyAuthJson;
  const codexFiles = await Promise.all([
    Promise.resolve(
      authJson
        ? {
            path: "~/.codex/auth.json",
            content: authJson,
            sensitive: true,
          }
        : undefined,
    ),
    readTextIfExists(hostCodexHomePath("config.toml")).then((content) =>
      content
        ? {
            path: "~/.codex/config.toml",
            content,
            sensitive: true,
          }
        : undefined),
    readTextIfExists(hostCodexHomePath("installation_id")).then((content) =>
      content
        ? {
            path: "~/.codex/installation_id",
            content,
          }
        : undefined),
  ]);
  const files = codexFiles.filter((value): value is NonNullable<typeof value> => Boolean(value));
  return {
    fragment: {
      id: "codex",
      files,
      fingerprintParts: files.map((file) => `${file.path}:${file.content}`),
    },
  };
};

const parseGhHostsForPortableProjection = (hostsYml: string | undefined): {
  readonly hostname: string;
  readonly user?: string;
  readonly gitProtocol?: string;
} => {
  if (!hostsYml) {
    return {
      hostname: "github.com",
    };
  }
  const lines = hostsYml.split(/\r?\n/);
  let hostname = "github.com";
  let user: string | undefined;
  let gitProtocol: string | undefined;
  for (const line of lines) {
    const hostMatch = line.match(/^([A-Za-z0-9._-]+):\s*$/);
    if (hostMatch) {
      hostname = hostMatch[1];
      continue;
    }
    const userMatch = line.match(/^\s*user:\s*(\S+)\s*$/);
    if (userMatch && !user) {
      user = userMatch[1];
      continue;
    }
    const protocolMatch = line.match(/^\s*git_protocol:\s*(\S+)\s*$/);
    if (protocolMatch && !gitProtocol) {
      gitProtocol = protocolMatch[1];
    }
  }
  return { hostname, user, gitProtocol };
};

const buildPortableGhHostsYml = (input: {
  readonly hostname: string;
  readonly token: string;
  readonly user?: string;
  readonly gitProtocol?: string;
}): string => [
  `${input.hostname}:`,
  input.user ? `    user: ${input.user}` : undefined,
  `    oauth_token: ${input.token}`,
  `    git_protocol: ${input.gitProtocol ?? "https"}`,
  "",
].filter(Boolean).join("\n");

const buildFingerprint = (
  templateVersion: string,
  fragments: ReadonlyArray<FactoryAuthProjectionFragment>,
): string => createHash("sha256")
  .update(JSON.stringify({
    templateVersion,
    fragments: fragments.map((fragment) => ({
      id: fragment.id,
      fingerprintParts: fragment.fingerprintParts ?? [],
    })),
  }))
  .digest("hex")
  .slice(0, 16);

const buildGitAuthFragment = async (): Promise<FactoryAuthProjectionFragment> => {
  const gitConfig = await readHostGitConfig();
  const content = [
    "[user]",
    `\tname = ${gitConfig.userName ?? "Receipt Factory"}`,
    `\temail = ${gitConfig.userEmail ?? "receipt-factory@local"}`,
    "[pull]",
    "\trebase = false",
  ].join("\n") + "\n";
  return {
    id: "git",
    files: [
      {
        path: "~/.gitconfig",
        content,
      },
    ],
    fingerprintParts: [content],
  };
};

const buildEnvAuthFragment = async (): Promise<FactoryAuthProjectionFragment> => {
  const env = GENERAL_AUTH_ENV_KEYS.reduce<Record<string, string>>((acc, key) => {
    const value = maybeString(process.env[key]);
    if (value) acc[key] = value;
    return acc;
  }, {});
  return {
    id: "env",
    env,
    fingerprintParts: Object.entries(env)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => `${key}=${value}`),
  };
};

const buildCodexAuthFragment = async (): Promise<FactoryAuthProjectionFragment> =>
  (await readHostCodexProfile()).fragment;

const buildGhAuthFragment = async (): Promise<FactoryAuthProjectionFragment> => {
  const [configYml, hostsYml] = await Promise.all([
    readTextIfExists(hostGhConfigPath("config.yml")),
    readTextIfExists(hostGhConfigPath("hosts.yml")),
  ]);
  let token = "";
  try {
    const { stdout } = await execFileAsync("gh", ["auth", "token"], {
      env: process.env,
      encoding: "utf-8",
      maxBuffer: 1024 * 1024,
    });
    token = stdout.trim();
  } catch {
    token = "";
  }
  const portableHost = parseGhHostsForPortableProjection(hostsYml);
  const portableHostsYml = token
    ? buildPortableGhHostsYml({
        hostname: portableHost.hostname,
        token,
        user: portableHost.user,
        gitProtocol: portableHost.gitProtocol,
      })
    : hostsYml;
  const files = [
    configYml
      ? {
          path: "~/.config/gh/config.yml",
          content: configYml,
          sensitive: true,
        }
      : undefined,
    portableHostsYml
      ? {
          path: "~/.config/gh/hosts.yml",
          content: portableHostsYml,
          sensitive: true,
        }
      : undefined,
  ].filter((value): value is NonNullable<typeof value> => Boolean(value));
  const env: Record<string, string> = {};
  if (token) {
    env.GH_TOKEN = token;
    env.GITHUB_TOKEN = token;
  }
  return {
    id: "gh",
    env,
    postApplyCommands: token ? ["gh auth setup-git"] : [],
    files,
    fingerprintParts: [
      ...(configYml ? [`config:${configYml}`] : []),
      ...(portableHostsYml ? [`hosts:${portableHostsYml}`] : []),
      ...(token ? [`token:${token}`] : []),
    ],
  };
};

const readAwsCacheFiles = async (
  hostDir: string,
  remoteDir: string,
): Promise<ReadonlyArray<NonNullable<FactoryAuthProjectionFragment["files"]>[number]>> => {
  const entries = await fs.readdir(hostDir, { withFileTypes: true }).catch(() => []);
  const files = await Promise.all(entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map(async (entry) => {
      const hostPath = path.join(hostDir, entry.name);
      const content = await readTextIfExists(hostPath);
      if (!content) return undefined;
      return {
        path: path.posix.join(remoteDir, entry.name),
        content,
        sensitive: true,
      };
    }));
  return files.filter((value): value is NonNullable<typeof value> => Boolean(value));
};

const buildAwsAuthFragment = async (): Promise<FactoryAuthProjectionFragment> => {
  const env = AWS_AUTH_ENV_KEYS.reduce<Record<string, string>>((acc, key) => {
    const value = maybeString(process.env[key]);
    if (value) acc[key] = value;
    return acc;
  }, {});
  const configPath = maybeString(process.env.AWS_CONFIG_FILE) ?? hostAwsPath("config");
  const credentialsPath = maybeString(process.env.AWS_SHARED_CREDENTIALS_FILE) ?? hostAwsPath("credentials");
  const [
    configContent,
    credentialsContent,
    ssoCacheFiles,
    cliCacheFiles,
  ] = await Promise.all([
    readTextIfExists(configPath),
    readTextIfExists(credentialsPath),
    readAwsCacheFiles(hostAwsPath("sso", "cache"), "~/.aws/sso/cache"),
    readAwsCacheFiles(hostAwsPath("cli", "cache"), "~/.aws/cli/cache"),
  ]);
  const files = [
    configContent
      ? {
          path: "~/.aws/config",
          content: configContent,
          sensitive: true,
        }
      : undefined,
    credentialsContent
      ? {
          path: "~/.aws/credentials",
          content: credentialsContent,
          sensitive: true,
        }
      : undefined,
    ...ssoCacheFiles,
    ...cliCacheFiles,
  ].filter((value): value is NonNullable<typeof value> => Boolean(value));

  // The guest receives host AWS files under canonical AWS CLI paths. Host env
  // overrides often point at absolute host-only paths, so remove them and let
  // the AWS CLI resolve config and credentials relative to guest HOME.
  for (const key of AWS_HOST_PATH_ENV_KEYS) {
    delete env[key];
  }
  if (!env.AWS_EC2_METADATA_DISABLED) env.AWS_EC2_METADATA_DISABLED = "true";

  return {
    id: "aws",
    env,
    files,
    fingerprintParts: [
      ...Object.entries(env)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, value]) => `${key}=${value}`),
      ...files.map((file) => `${file.path}:${file.content}`),
    ],
  };
};

const mergeAuthProjectionFragments = (
  templateVersion: string,
  fragments: ReadonlyArray<FactoryAuthProjectionFragment>,
): FactoryAuthProjection => {
  const env = fragments.reduce<Record<string, string>>((acc, fragment) => {
    for (const [key, value] of Object.entries(fragment.env ?? {})) {
      acc[key] = value;
    }
    return acc;
  }, {});
  const postApplyCommands = fragments.flatMap((fragment) => fragment.postApplyCommands ?? []);
  const files = fragments.flatMap((fragment) => fragment.files ?? []);
  const envLines = Object.entries(env)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`);
  return {
    version: `${templateVersion}:${buildFingerprint(templateVersion, fragments)}`,
    env,
    postApplyCommands,
    files: [
      ...files,
      {
        path: "~/.receipt/auth.env",
        content: `${envLines.join("\n")}\n`,
        sensitive: envLines.length > 0,
      },
    ],
  };
};

export const createDefaultLimaAuthProjector = (templateVersion: string): FactoryAuthProjector => ({
  project: async (): Promise<FactoryAuthProjection> => {
    const fragments = await Promise.all([
      buildGitAuthFragment(),
      buildEnvAuthFragment(),
      buildCodexAuthFragment(),
      buildGhAuthFragment(),
      buildAwsAuthFragment(),
    ]);
    return mergeAuthProjectionFragments(templateVersion, fragments);
  },
});

export const applyAuthProjection = async (
  lease: FactoryComputerLease,
  projection: FactoryAuthProjection,
  remoteHome: string,
  remoteCodexHome?: string,
): Promise<void> => {
  for (const file of projection.files) {
    const remotePath = file.path.startsWith("~/")
      ? path.posix.join(remoteHome, file.path.slice(2))
      : file.path;
    await lease.writeFile(remotePath, file.content);
    if (remoteCodexHome && file.path.startsWith("~/.codex/")) {
      const mirroredPath = path.posix.join(remoteCodexHome, file.path.slice("~/.codex/".length));
      await lease.writeFile(mirroredPath, file.content);
    }
  }
  for (const command of projection.postApplyCommands ?? []) {
    const result = await lease.exec(command, {
      env: {
        HOME: remoteHome,
        ...(projection.env ?? {}),
      },
      timeoutMs: 120_000,
    });
    if ((result.exitCode ?? 1) !== 0) {
      throw new FactoryComputerCapabilityError(
        result.stderr || `Failed to apply guest auth command: ${command}`,
      );
    }
  }
};

class LimaComputerLease implements FactoryComputerLease {
  readonly handle: FactoryComputerLeaseHandle;
  private readonly config: FactoryLimaConfig;

  constructor(
    handle: FactoryComputerLeaseHandle,
    config: FactoryLimaConfig,
  ) {
    this.handle = handle;
    this.config = config;
  }

  async exec(
    command: string,
    opts: FactoryComputerExecOptions = {},
  ): Promise<FactoryComputerExecResult> {
    const remoteCommand = wrapCommandWithEnv(command, opts.env);
    const args = [
      "shell",
      ...(opts.cwd ? ["--workdir", opts.cwd] : []),
      this.handle.computerId,
      "sh",
      "-lc",
      remoteCommand,
    ];
    const child = spawn(this.config.bin, args, {
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const startedAt = Date.now();
    void Promise.resolve(opts.onStarted?.({
      pid: child.pid ?? undefined,
      startedAt,
      command: redactSensitiveCommand([this.config.bin, ...args].join(" ")),
    })).catch(() => undefined);

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let spawnError: Error | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, Math.max(1_000, opts.timeoutMs ?? 60_000));

    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      void Promise.resolve(opts.onStdout?.(chunk)).catch(() => undefined);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
      void Promise.resolve(opts.onStderr?.(chunk)).catch(() => undefined);
    });
    child.on("error", (error) => {
      spawnError = error;
    });

    if (opts.stdin) child.stdin.end(opts.stdin);
    else child.stdin.end();

    const result = await new Promise<FactoryComputerExecResult>((resolve) => {
      child.on("close", (code, signal) => {
        resolve({
          exitCode: code,
          signal,
          stdout,
          stderr,
        });
      });
    });
    clearTimeout(timer);
    if (spawnError) {
      const message = isMissingExecutableMessage(spawnError.message)
        ? `Lima CLI '${this.config.bin}' was not found`
        : spawnError.message;
      throw new FactoryComputerExecutionUnavailableError(message);
    }
    if (timedOut) {
      return {
        ...result,
        stderr: `${stderr}${stderr ? "\n" : ""}Lima exec timed out after ${opts.timeoutMs ?? 60_000}ms`,
      };
    }
    return result;
  }

  async upload(localPath: string, remotePath: string): Promise<void> {
    await execFileAsync(this.config.bin, [
      "copy",
      localPath,
      `${this.handle.computerId}:${remotePath}`,
    ], {
      env: process.env,
      encoding: "utf-8",
      maxBuffer: 32 * 1024 * 1024,
    }).catch((error) => {
      throw new FactoryComputerAcquireError(
        `Lima upload failed for ${localPath} -> ${this.handle.computerId}:${remotePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  async download(remotePath: string, localPath: string): Promise<void> {
    await fs.mkdir(path.dirname(localPath), { recursive: true });
    await execFileAsync(this.config.bin, [
      "copy",
      `${this.handle.computerId}:${remotePath}`,
      localPath,
    ], {
      env: process.env,
      encoding: "utf-8",
      maxBuffer: 32 * 1024 * 1024,
    }).catch((error) => {
      throw new FactoryComputerAcquireError(
        `Lima download failed for ${this.handle.computerId}:${remotePath} -> ${localPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  }

  async readFile(remotePath: string): Promise<string> {
    const result = await this.exec(`cat ${shellQuote(remotePath)}`);
    if ((result.exitCode ?? 1) !== 0) {
      throw new FactoryComputerCapabilityError(result.stderr || `Unable to read remote file ${remotePath}`);
    }
    return result.stdout;
  }

  async writeFile(remotePath: string, content: string): Promise<void> {
    const parentDir = path.posix.dirname(remotePath);
    const result = await this.exec(
      `mkdir -p ${shellQuote(parentDir)} && cat > ${shellQuote(remotePath)}`,
      { stdin: content },
    );
    if ((result.exitCode ?? 1) !== 0) {
      throw new FactoryComputerCapabilityError(result.stderr || `Unable to write remote file ${remotePath}`);
    }
  }

  async probe(): Promise<FactoryComputerCapabilitySnapshot> {
    const remoteHome = this.handle.remoteWorkspaceRoot
      ? remoteHomeForWorkspace(this.handle.remoteWorkspaceRoot)
      : this.config.remoteHomeOverride ?? DEFAULT_REMOTE_HOME;
    const result = await this.exec([
      "printf 'codex='; command -v codex >/dev/null && echo true || echo false",
      "printf 'git='; command -v git >/dev/null && echo true || echo false",
      "printf 'gh='; command -v gh >/dev/null && echo true || echo false",
      "printf 'bun='; command -v bun >/dev/null && echo true || echo false",
      "printf 'node='; command -v node >/dev/null && echo true || echo false",
      `printf 'templateVersion='; cat ${shellQuote(path.posix.join(remoteHome, ".receipt", "factory-template-version"))} 2>/dev/null || echo unknown`,
    ].join("; "));
    if ((result.exitCode ?? 1) !== 0) {
      throw new FactoryComputerCapabilityError(result.stderr || "Unable to probe the Lima computer");
    }
    const snapshot: Record<string, string | boolean> = {};
    for (const line of result.stdout.split(/\r?\n/)) {
      const [key, value] = line.split("=", 2);
      if (!key || value === undefined) continue;
      const trimmed = value.trim();
      snapshot[key.trim()] = trimmed === "true"
        ? true
        : trimmed === "false"
          ? false
          : trimmed;
    }
    return snapshot;
  }

  async destroy(): Promise<void> {
    await execFileAsync(this.config.bin, [
      "stop",
      this.handle.computerId,
    ], {
      env: process.env,
      encoding: "utf-8",
      maxBuffer: 8 * 1024 * 1024,
    }).catch(() => undefined);
    await execFileAsync(this.config.bin, [
      "delete",
      this.handle.computerId,
      "--force",
    ], {
      env: process.env,
      encoding: "utf-8",
      maxBuffer: 8 * 1024 * 1024,
    }).catch(() => undefined);
  }
}

const ensureBaseTemplate = async (config: FactoryLimaConfig): Promise<void> => {
  const instances = await listLimaInstances(config.bin);
  const templateExists = instances.includes(config.templateName);
  try {
    if (!templateExists) {
      await execFileAsync(config.bin, [
        "create",
        `--name=${config.templateName}`,
        "template:debian-13",
        "--set",
        ".mounts=[]",
        `--disk=${config.templateDiskGb}`,
        `--memory=${config.templateMemoryGb}`,
        `--cpus=${config.templateCpus}`,
        "--tty=false",
      ], {
        env: process.env,
        encoding: "utf-8",
        maxBuffer: 16 * 1024 * 1024,
      });
    }
    await execFileAsync(config.bin, [
      "start",
      config.templateName,
    ], {
      env: process.env,
      encoding: "utf-8",
      maxBuffer: 16 * 1024 * 1024,
    });
    const templateVersion = await readRemoteTemplateVersion(
      config.bin,
      config.templateName,
    );
    if (templateVersion !== config.templateVersion) {
      const guestSetupScript = await readReceiptLimaGuestSetupScript();
      await runLimaSetupScript(
        config.bin,
        config.templateName,
        guestSetupScript,
        {
          RECEIPT_LIMA_TEMPLATE_VERSION: config.templateVersion,
        },
      );
    }
    await execFileAsync(config.bin, [
      "stop",
      config.templateName,
    ], {
      env: process.env,
      encoding: "utf-8",
      maxBuffer: 16 * 1024 * 1024,
    }).catch(() => undefined);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isMissingExecutableMessage(message)) {
      throw new FactoryComputerExecutionUnavailableError(
        `Lima CLI '${config.bin}' was not found`,
      );
    }
    throw new FactoryComputerAcquireError(`Failed to prepare the Receipt Lima template '${config.templateName}': ${message}`);
  }
};

export const createLimaComputerBackend = (
  config: Partial<FactoryLimaConfig> = {},
): FactoryComputerBackend => {
  const resolved = {
    ...defaultLimaConfig(config.repoRoot),
    ...config,
  };

  const waitUntilReady = async (computerId: string): Promise<void> => {
    const deadline = Date.now() + resolved.bootTimeoutMs;
    while (Date.now() < deadline) {
      try {
        await execFileAsync(resolved.bin, ["shell", computerId, "true"], {
          env: process.env,
          encoding: "utf-8",
          maxBuffer: 8 * 1024 * 1024,
        });
        return;
      } catch {
        await new Promise((resolveWait) => setTimeout(resolveWait, 1_000));
      }
    }
    throw new FactoryComputerAcquireError(
      `Timed out waiting for Lima computer '${computerId}' to become ready after ${resolved.bootTimeoutMs}ms`,
    );
  };

  const ensureStarted = async (computerId: string): Promise<void> => {
    await execFileAsync(resolved.bin, [
      "start",
      computerId,
    ], {
      env: process.env,
      encoding: "utf-8",
      maxBuffer: 16 * 1024 * 1024,
    }).catch(() => undefined);
    await waitUntilReady(computerId);
  };

  return {
    acquire: async (input) => {
      await ensureBaseTemplate(resolved);
      const computerId = sanitizeComputerId(input.objectiveId);
      const instances = await listLimaInstances(resolved.bin);
      if (!instances.includes(computerId)) {
        try {
          await execFileAsync(resolved.bin, [
            "clone",
            resolved.templateName,
            computerId,
            "--tty=false",
          ], {
            env: process.env,
            encoding: "utf-8",
            maxBuffer: 16 * 1024 * 1024,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          throw new FactoryComputerAcquireError(`Failed to clone Lima template '${resolved.templateName}' into '${computerId}': ${message}`);
        }
      }
      await ensureStarted(computerId);
      const remoteHome = resolved.remoteHomeOverride
        ?? await readRemoteHome(resolved.bin, computerId);
      const remoteWorkspaceRoot = path.posix.join(
        resolved.remoteWorkspaceRootOverride
          ?? path.posix.join(remoteHome, "receipt-workspaces"),
        input.objectiveId,
      );
      return new LimaComputerLease({
        computerId,
        machineId: computerId,
        remoteWorkspaceRoot,
        templateVersion: resolved.templateVersion,
        acquiredAt: Date.now(),
      }, resolved);
    },
    reconnect: async (handle) => {
      const instances: ReadonlyArray<string> = await listLimaInstances(resolved.bin).catch(() => [] as string[]);
      if (!instances.includes(handle.computerId)) return undefined;
      await ensureStarted(handle.computerId).catch(() => undefined);
      try {
        await execFileAsync(resolved.bin, ["shell", handle.computerId, "true"], {
          env: process.env,
          encoding: "utf-8",
          maxBuffer: 8 * 1024 * 1024,
        });
        const remoteHome = resolved.remoteHomeOverride
          ?? await readRemoteHome(resolved.bin, handle.computerId);
        const remoteWorkspaceRoot = handle.remoteWorkspaceRoot
          ?? path.posix.join(
            resolved.remoteWorkspaceRootOverride
              ?? path.posix.join(remoteHome, "receipt-workspaces"),
            path.posix.basename(handle.computerId),
          );
        return new LimaComputerLease({
          ...handle,
          remoteWorkspaceRoot,
        }, resolved);
      } catch {
        return undefined;
      }
    },
  };
};

const remoteWorkspaceMarkerPath = (remoteWorkspacePath: string): string =>
  path.posix.join(remoteWorkspacePath, REMOTE_WORKSPACE_MARKER_RELATIVE_PATH);

const remoteGitPathspec = (): string =>
  ". ':(exclude).receipt' ':(exclude).receipt/**'";

const remoteDiffCommand = (kind: "patch" | "name-only"): string => [
  "tmp_index=$(mktemp)",
  "rm -f \"$tmp_index\"",
  "trap 'rm -f \"$tmp_index\"' EXIT",
  "GIT_INDEX_FILE=\"$tmp_index\" git read-tree HEAD",
  `GIT_INDEX_FILE="$tmp_index" git add -A -- ${remoteGitPathspec()}`,
  kind === "patch"
    ? `GIT_INDEX_FILE="$tmp_index" git diff --binary --cached HEAD -- ${remoteGitPathspec()}`
    : `GIT_INDEX_FILE="$tmp_index" git diff --name-only --cached HEAD -- ${remoteGitPathspec()}`,
].join("; ");

const createLimaWorkspaceTransport = (): FactoryWorkspaceTransport => ({
  ensureWorkspace: async (input) => {
    const expectedMarker = buildRemoteWorkspaceMarker({
      ...input.identity,
      remotePath: input.remoteWorkspacePath,
    });
    const existingMarkerRaw = await input.lease.readFile(remoteWorkspaceMarkerPath(input.remoteWorkspacePath)).catch(() => undefined);
    if (remoteWorkspaceMarkerMatches(parseRemoteWorkspaceMarker(existingMarkerRaw), expectedMarker)) {
      const probe = await input.lease.exec(
        `test -d ${shellQuote(path.posix.join(input.remoteWorkspacePath, ".git"))}`,
      );
      if ((probe.exitCode ?? 1) === 0) return;
    }

    const tarPath = await createTempTarPath("receipt-lima-push");
    const remoteTempRoot = remoteTempRootForWorkspace(input.remoteWorkspacePath);
    const remoteTarPath = path.posix.join(remoteTempRoot, "workspace.tar");
    try {
      await createWorkspaceTar(input.localWorkspacePath, tarPath, { includeGit: true });
      const prepare = await input.lease.exec(
        `mkdir -p ${shellQuote(remoteTempRoot)} ${shellQuote(input.remoteWorkspacePath)}`,
      );
      if ((prepare.exitCode ?? 1) !== 0) {
        throw new FactoryComputerCapabilityError(
          prepare.stderr || `Failed to prepare the remote workspace at ${input.remoteWorkspacePath}`,
        );
      }
      await input.lease.upload(tarPath, remoteTarPath);
      const extract = await input.lease.exec([
        `rm -rf ${shellQuote(input.remoteWorkspacePath)}`,
        `mkdir -p ${shellQuote(input.remoteWorkspacePath)}`,
        `tar -xf ${shellQuote(remoteTarPath)} -C ${shellQuote(input.remoteWorkspacePath)}`,
        `rm -f ${shellQuote(remoteTarPath)}`,
      ].join("; "));
      if ((extract.exitCode ?? 1) !== 0) {
        throw new FactoryComputerCapabilityError(
          extract.stderr || `Failed to unpack the task workspace in ${input.remoteWorkspacePath}`,
        );
      }
      await input.lease.writeFile(
        remoteWorkspaceMarkerPath(input.remoteWorkspacePath),
        JSON.stringify(expectedMarker, null, 2),
      );
    } finally {
      await fs.rm(path.dirname(tarPath), { recursive: true, force: true }).catch(() => undefined);
    }
  },
  collectArtifacts: async (input) => {
    const tarPath = await createTempTarPath("receipt-lima-pull");
    const remoteTempRoot = remoteTempRootForWorkspace(input.remoteWorkspacePath);
    const remoteTarPath = path.posix.join(remoteTempRoot, "workspace-artifacts.tar");
    try {
      const archive = await input.lease.exec([
        `mkdir -p ${shellQuote(remoteTempRoot)}`,
        `if [ -d ${shellQuote(path.posix.join(input.remoteWorkspacePath, ".receipt", "factory"))} ]; then tar -cf ${shellQuote(remoteTarPath)} -C ${shellQuote(input.remoteWorkspacePath)} .receipt/factory; else tar -cf ${shellQuote(remoteTarPath)} -T /dev/null; fi`,
      ].join("; "));
      if ((archive.exitCode ?? 1) !== 0) {
        throw new FactoryComputerCapabilityError(
          archive.stderr || `Failed to archive remote Receipt artifacts from ${input.remoteWorkspacePath}`,
        );
      }
      await input.lease.download(remoteTarPath, tarPath);
      await fs.mkdir(input.localWorkspacePath, { recursive: true });
      await execFileAsync("tar", [
        "-xf",
        tarPath,
        "-C",
        input.localWorkspacePath,
      ], {
        env: { ...process.env, COPYFILE_DISABLE: "1" },
        encoding: "utf-8",
        maxBuffer: 32 * 1024 * 1024,
      });
      await input.lease.exec(`rm -f ${shellQuote(remoteTarPath)}`).catch(() => undefined);
    } finally {
      await fs.rm(path.dirname(tarPath), { recursive: true, force: true }).catch(() => undefined);
    }
  },
  collectChanges: async (input) => {
    const [patchResult, namesResult] = await Promise.all([
      input.lease.exec(remoteDiffCommand("patch"), {
        cwd: input.remoteWorkspacePath,
        timeoutMs: 120_000,
      }),
      input.lease.exec(remoteDiffCommand("name-only"), {
        cwd: input.remoteWorkspacePath,
        timeoutMs: 120_000,
      }),
    ]);
    if ((patchResult.exitCode ?? 1) !== 0) {
      throw new FactoryComputerCapabilityError(
        patchResult.stderr || `Failed to generate remote workspace patch from ${input.remoteWorkspacePath}`,
      );
    }
    if ((namesResult.exitCode ?? 1) !== 0) {
      throw new FactoryComputerCapabilityError(
        namesResult.stderr || `Failed to list remote workspace patch files from ${input.remoteWorkspacePath}`,
      );
    }
    const patch = patchResult.stdout;
    const envelope = buildRemotePatchEnvelope({
      identity: input.identity,
      patch,
      touchedFiles: namesResult.stdout.split(/\r?\n/),
    });
    try {
      await applyRemotePatchToLocalWorkspace({
        localWorkspacePath: input.localWorkspacePath,
        envelope,
        patch,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new FactoryComputerSyncError(message);
    }
  },
});

type LimaExecutionBackendOptions = {
  readonly objectiveId: string;
  readonly currentLease?: FactoryComputerLeaseRecord;
  readonly onLeaseUpdated: (
    lease: FactoryComputerLeaseHandle,
  ) => Promise<void>;
  readonly localRunCodex: (
    input: CodexRunInput,
    control?: CodexRunControl,
  ) => Promise<CodexRunResult>;
  readonly authProjector?: FactoryAuthProjector;
  readonly repoRoot?: string;
};

export const createLimaExecutionBackend = (
  opts: LimaExecutionBackendOptions,
): FactoryExecutionBackend => {
  const config = defaultLimaConfig(opts.repoRoot);
  const computerBackend = createLimaComputerBackend(config);
  const workspaceTransport = createLimaWorkspaceTransport();
  const authProjector = opts.authProjector ?? createDefaultLimaAuthProjector(config.templateVersion);
  let cachedLeaseRecord = opts.currentLease;
  let cachedLeasePromise: Promise<FactoryComputerLease> | undefined;

  const ensureLease = async (): Promise<FactoryComputerLease> => {
    if (cachedLeasePromise) return cachedLeasePromise;
    cachedLeasePromise = (async () => {
      const reconnectHandle = cachedLeaseRecord
        ? {
            computerId: cachedLeaseRecord.computerId,
            machineId: cachedLeaseRecord.machineId,
            remoteWorkspaceRoot: cachedLeaseRecord.remoteWorkspaceRoot,
            capabilitySnapshot: cachedLeaseRecord.capabilitySnapshot,
            templateVersion: cachedLeaseRecord.templateVersion,
            acquiredAt: cachedLeaseRecord.acquiredAt,
            reconstructedAt: cachedLeaseRecord.reconstructedAt,
            reconstructionCount: cachedLeaseRecord.reconstructionCount,
          }
        : undefined;
      const reconnected = reconnectHandle
        ? await computerBackend.reconnect(reconnectHandle)
        : undefined;
      const lease = reconnected ?? await computerBackend.acquire({
        objectiveId: opts.objectiveId,
      });
      const reconstructedAt = !reconnected && cachedLeaseRecord ? Date.now() : undefined;
      const reconstructionCount = !reconnected && cachedLeaseRecord
        ? Math.max(1, (cachedLeaseRecord.reconstructionCount ?? 0) + 1)
        : cachedLeaseRecord?.reconstructionCount;
      const nextRecord = {
        computerId: lease.handle.computerId,
        machineId: lease.handle.machineId,
        remoteWorkspaceRoot: lease.handle.remoteWorkspaceRoot,
        capabilitySnapshot: lease.handle.capabilitySnapshot,
        templateVersion: lease.handle.templateVersion,
        acquiredAt: lease.handle.acquiredAt,
        reconstructedAt,
        reconstructionCount,
      };
      const leaseChanged = !cachedLeaseRecord
        || cachedLeaseRecord.computerId !== nextRecord.computerId
        || cachedLeaseRecord.reconstructionCount !== nextRecord.reconstructionCount
        || cachedLeaseRecord.templateVersion !== nextRecord.templateVersion;
      cachedLeaseRecord = nextRecord;
      if (leaseChanged) {
        await opts.onLeaseUpdated({
          ...lease.handle,
          reconstructedAt,
          reconstructionCount,
        });
      }
      return new LimaComputerLease({
        ...lease.handle,
        reconstructedAt,
        reconstructionCount,
      }, config);
    })().catch((error) => {
      cachedLeasePromise = undefined;
      throw error;
    });
    return cachedLeasePromise;
  };

  const runCodexRemotely = async (
    input: CodexRunInput,
    control?: CodexRunControl,
  ): Promise<CodexRunResult> => {
    await emitFactoryJobProgress(control, {
      phase: "computer_workspace",
      eventType: "computer.lease.acquire",
      summary: "Connecting to the computer.",
      candidateId: input.candidateId,
    });
    const lease = await ensureLease();
    const remoteWorkspaceRoot =
      lease.handle.remoteWorkspaceRoot ??
      path.posix.join(
        config.remoteWorkspaceRootOverride
          ?? path.posix.join(config.remoteHomeOverride ?? DEFAULT_REMOTE_HOME, "receipt-workspaces"),
        opts.objectiveId,
      );
    const workspaceIdentity = await workspaceIdentityForCodexInput(input, opts.objectiveId);
    const remoteWorkspacePath = remoteWorkspacePathForIdentity(remoteWorkspaceRoot, workspaceIdentity);
    const remoteHome = config.remoteHomeOverride
      ?? remoteHomeForWorkspace(remoteWorkspaceRoot);
    const remotePromptPath = localToRemotePath(
      input.workspacePath,
      remoteWorkspacePath,
      input.promptPath,
      "promptPath",
    ) ?? path.posix.join(remoteWorkspacePath, ".receipt", "factory", "prompt.md");
    const remoteLastMessagePath = localToRemotePath(
      input.workspacePath,
      remoteWorkspacePath,
      input.lastMessagePath,
      "lastMessagePath",
    ) ?? path.posix.join(remoteWorkspacePath, ".receipt", "factory", "last-message.txt");
    const remoteOutputSchemaPath = localToRemotePath(
      input.workspacePath,
      remoteWorkspacePath,
      input.outputSchemaPath,
      "outputSchemaPath",
    );

    await fs.mkdir(path.dirname(input.promptPath), { recursive: true });
    await fs.writeFile(input.promptPath, input.prompt, "utf-8");
    await fs.rm(input.lastMessagePath, { force: true }).catch(() => undefined);
    await resetLogFile(input.stdoutPath);
    await resetLogFile(input.stderrPath);

    await emitFactoryJobProgress(control, {
      phase: "computer_workspace",
      eventType: "computer.workspace.ensure",
      summary: "Preparing persistent computer workspace.",
      workspaceId: workspaceIdentity.workspaceId,
      candidateId: workspaceIdentity.candidateId,
    });
    await workspaceTransport.ensureWorkspace({
      lease,
      localWorkspacePath: input.workspacePath,
      remoteWorkspacePath,
      identity: workspaceIdentity,
    });
    await emitFactoryJobProgress(control, {
      phase: "computer_workspace",
      eventType: "computer.workspace.ready",
      summary: "Persistent computer workspace is ready.",
      workspaceId: workspaceIdentity.workspaceId,
      candidateId: workspaceIdentity.candidateId,
    });
    const projection = await authProjector.project();
    const remoteCodexHome = input.isolateCodexHome
      ? isolatedCodexHomeForRemoteWorkspace(remoteWorkspacePath, remoteHome)
      : undefined;
    await applyAuthProjection(lease, projection, remoteHome, remoteCodexHome);
    const remoteEnv = buildRemoteEnv({
      localEnv: { ...process.env, ...input.env },
      projectedEnv: projection.env,
      remoteWorkspacePath,
      remoteHome,
      includeCodexHome: Boolean(input.isolateCodexHome),
      remotePath: resolveRemotePath(remoteHome, config.remotePathOverride),
    });
    const stdoutParts: string[] = [];
    const stderrParts: string[] = [];
    let stdoutJsonBuffer = "";
    let observedCommandCount = 0;
    const consumeRemoteCodexJson = async (chunk: string): Promise<void> => {
      if (!input.jsonOutput) return;
      stdoutJsonBuffer += chunk;
      while (stdoutJsonBuffer.includes("\n")) {
        const newlineIndex = stdoutJsonBuffer.indexOf("\n");
        const line = stdoutJsonBuffer.slice(0, newlineIndex).trim();
        stdoutJsonBuffer = stdoutJsonBuffer.slice(newlineIndex + 1);
        if (!line) continue;
        const parsed = (() => {
          try {
            return asRecord(JSON.parse(line));
          } catch {
            return undefined;
          }
        })();
        if (!parsed) continue;
        const update = progressFromCodexJsonEvent(parsed);
        if (!update) continue;
        if (
          update.eventType?.startsWith("item.")
          && typeof update.summary === "string"
          && update.summary.toLowerCase().includes("command")
        ) {
          observedCommandCount += 1;
        }
        await emitFactoryJobProgress(
          control,
          factoryProgressFromCodexUpdate({
            ...update,
            stdoutTail: clipTail(stdoutParts.join(""), 900),
            stderrTail: clipTail(stderrParts.join(""), 600),
          }, {
            workspaceId: workspaceIdentity.workspaceId,
            candidateId: workspaceIdentity.candidateId,
            commandCount: observedCommandCount,
          }),
        );
      }
    };
    await emitFactoryJobProgress(control, {
      phase: "agent_running",
      eventType: "computer.codex.start",
      summary: `Codex is running inside computer ${lease.handle.computerId}.`,
      workspaceId: workspaceIdentity.workspaceId,
      candidateId: workspaceIdentity.candidateId,
    });
    const result = await lease.exec(buildRemoteCodexCommand({
      codexInput: input,
      remoteWorkspacePath,
      remotePromptPath,
      remoteLastMessagePath,
      remoteOutputSchemaPath,
      remoteCommandDataDir: commandDataDirForRemoteWorkspace(remoteWorkspacePath),
      remoteHome,
    }), {
      cwd: remoteWorkspacePath,
      env: remoteEnv,
      timeoutMs: input.timeoutMs,
      onStarted: async (started) => {
        if (!control?.onChildSpawn) return;
        await control.onChildSpawn({
          pid: started.pid ?? 0,
          command: started.command,
          workspacePath: input.workspacePath,
          startedAt: started.startedAt,
        });
      },
      onStdout: async (chunk) => {
        stdoutParts.push(chunk);
        await fs.appendFile(input.stdoutPath, chunk, "utf-8").catch(() => undefined);
        await consumeRemoteCodexJson(chunk);
      },
      onStderr: async (chunk) => {
        stderrParts.push(chunk);
        await fs.appendFile(input.stderrPath, chunk, "utf-8").catch(() => undefined);
      },
    });
    // The registered local child is the `limactl shell` transport. Once the
    // remote command exits, artifact pull-back is controller work and should not
    // be reported as a still-running Codex child.
    await Promise.resolve(control?.onChildExit?.({
      pid: 0,
      command: `limactl shell ${lease.handle.computerId}`,
      workspacePath: input.workspacePath,
      startedAt: Date.now(),
      exitCode: result.exitCode,
      signal: (result.signal as NodeJS.Signals | null) ?? null,
    })).catch(() => undefined);
    await emitFactoryJobProgress(control, {
      phase: "collecting_artifacts",
      eventType: "computer.artifacts.collect",
      summary: "Collecting task artifacts.",
      workspaceId: workspaceIdentity.workspaceId,
      candidateId: workspaceIdentity.candidateId,
    });
    await workspaceTransport.collectArtifacts({
      lease,
      remoteWorkspacePath,
      localWorkspacePath: input.workspacePath,
    });
    await emitFactoryJobProgress(control, {
      phase: "reconciling_patch",
      eventType: "computer.patch.collect",
      summary: "Collecting remote workspace changes.",
      workspaceId: workspaceIdentity.workspaceId,
      candidateId: workspaceIdentity.candidateId,
    });
    await workspaceTransport.collectChanges({
      lease,
      remoteWorkspacePath,
      localWorkspacePath: input.workspacePath,
      identity: workspaceIdentity,
    });
    await emitFactoryJobProgress(control, {
      phase: "complete",
      eventType: "computer.complete",
      summary: "Computer execution finished.",
      workspaceId: workspaceIdentity.workspaceId,
      candidateId: workspaceIdentity.candidateId,
    });
    const stdout = stdoutParts.join("");
    const stderr = stderrParts.join("");
    await fs.writeFile(input.stdoutPath, stdout, "utf-8");
    await fs.writeFile(input.stderrPath, stderr, "utf-8");
    return {
      exitCode: result.exitCode,
      signal: (result.signal as NodeJS.Signals | null) ?? null,
      stdout,
      stderr,
      lastMessage: await readTextIfExists(input.lastMessagePath),
    };
  };

  const runChecksRemotely = async (input: {
    readonly commands: ReadonlyArray<string>;
    readonly workspacePath: string;
  }): Promise<ReadonlyArray<FactoryCheckResult>> => {
    const lease = await ensureLease();
    const remoteWorkspaceRoot =
      lease.handle.remoteWorkspaceRoot ??
      path.posix.join(
        config.remoteWorkspaceRootOverride
          ?? path.posix.join(config.remoteHomeOverride ?? DEFAULT_REMOTE_HOME, "receipt-workspaces"),
        opts.objectiveId,
      );
    const workspaceIdentity = await workspaceIdentityForPath(input.workspacePath, opts.objectiveId);
    const remoteWorkspacePath = remoteWorkspacePathForIdentity(remoteWorkspaceRoot, workspaceIdentity);
    const remoteHome = config.remoteHomeOverride
      ?? remoteHomeForWorkspace(remoteWorkspaceRoot);
    await workspaceTransport.ensureWorkspace({
      lease,
      localWorkspacePath: input.workspacePath,
      remoteWorkspacePath,
      identity: workspaceIdentity,
    });
    const projection = await authProjector.project();
    await applyAuthProjection(lease, projection, remoteHome);
    const remoteEnv = buildRemoteEnv({
      localEnv: process.env,
      projectedEnv: projection.env,
      remoteWorkspacePath,
      remoteHome,
      includeCodexHome: false,
      remotePath: resolveRemotePath(remoteHome, config.remotePathOverride),
    });
    const results: FactoryCheckResult[] = [];
    for (const command of input.commands) {
      const startedAt = Date.now();
      const execResult = await lease.exec(command, {
        cwd: remoteWorkspacePath,
        env: remoteEnv,
        timeoutMs: 60 * 60 * 1000,
      });
      results.push({
        command,
        ok: (execResult.exitCode ?? 1) === 0,
        exitCode: execResult.exitCode ?? 1,
        stdout: execResult.stdout,
        stderr: execResult.stderr,
        startedAt,
        finishedAt: Date.now(),
      });
      if ((execResult.exitCode ?? 1) !== 0) break;
    }
    return results;
  };

  return {
    path: "computer",
    runTaskCodex: runCodexRemotely,
    runChecks: runChecksRemotely,
    runPublishCodex: runCodexRemotely,
  };
};
