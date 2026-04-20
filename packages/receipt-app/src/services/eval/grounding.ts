import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import type { EvalGroundingSnapshot } from "./types";

type WorkspacePackageJson = {
  readonly name?: string;
  readonly scripts?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
};

const readJsonIfPresent = async <T>(targetPath: string): Promise<T | undefined> => {
  try {
    return JSON.parse(await fs.readFile(targetPath, "utf-8")) as T;
  } catch {
    return undefined;
  }
};

const execFileAsync = promisify(execFile);

const listWorkspaces = async (repoRoot: string): Promise<ReadonlyArray<string>> => {
  const rootPackage = await readJsonIfPresent<{ readonly workspaces?: ReadonlyArray<string> }>(
    path.join(repoRoot, "package.json"),
  );
  const patterns = rootPackage?.workspaces ?? [];
  const roots: string[] = [];
  for (const pattern of patterns) {
    const trimmed = pattern.trim();
    if (!trimmed.endsWith("/*")) continue;
    const parentDir = path.join(repoRoot, trimmed.slice(0, -2));
    try {
      const entries = await fs.readdir(parentDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) roots.push(path.join(parentDir, entry.name));
      }
    } catch {
      // ignore missing workspace roots
    }
  }
  return roots.sort((left, right) => left.localeCompare(right));
};

const readWorkspacePackages = async (
  repoRoot: string,
): Promise<EvalGroundingSnapshot["packageOwnership"]> => {
  const workspaces = await listWorkspaces(repoRoot);
  const packages = await Promise.all(workspaces.map(async (workspacePath) => {
    const pkg = await readJsonIfPresent<WorkspacePackageJson>(path.join(workspacePath, "package.json"));
    return {
      name: pkg?.name ?? path.relative(repoRoot, workspacePath),
      root: path.relative(repoRoot, workspacePath) || ".",
      scripts: Object.keys(pkg?.scripts ?? {}).sort(),
      dependencies: Object.keys(pkg?.dependencies ?? {}).sort(),
    };
  }));
  return packages;
};

const readBuildGraph = async (
  repoRoot: string,
): Promise<EvalGroundingSnapshot["buildGraph"]> => {
  const packages = await readWorkspacePackages(repoRoot);
  const workspaceNames = new Set(packages.map((entry) => entry.name));
  const graph = await Promise.all(packages.map(async (entry) => {
    const pkg = await readJsonIfPresent<WorkspacePackageJson>(
      path.join(repoRoot, entry.root, "package.json"),
    );
    const dependencies = Object.keys(pkg?.dependencies ?? {})
      .filter((name) => workspaceNames.has(name))
      .sort();
    return {
      workspace: entry.name,
      dependsOn: dependencies,
    };
  }));
  return graph;
};

const readTestOwnership = async (
  repoRoot: string,
): Promise<EvalGroundingSnapshot["testOwnership"]> => {
  const packages = await readWorkspacePackages(repoRoot);
  return Promise.all(packages.map(async (entry) => {
    const pkg = await readJsonIfPresent<WorkspacePackageJson>(
      path.join(repoRoot, entry.root, "package.json"),
    );
    const testCommand = pkg?.scripts?.test;
    const srcRoot = path.join(repoRoot, entry.root, "src");
    const testRoots = [];
    try {
      await fs.access(srcRoot);
      testRoots.push(path.relative(repoRoot, srcRoot) || "src");
    } catch {
      // no source root
    }
    return {
      workspace: entry.name,
      testCommand,
      testRoots,
    };
  }));
};

const extractEnvVariables = (text: string): ReadonlyArray<string> =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && line.includes("="))
    .map((line) => line.split("=")[0]?.trim() ?? "")
    .filter(Boolean)
    .sort();

const readEnvContracts = async (
  repoRoot: string,
): Promise<EvalGroundingSnapshot["envContracts"]> => {
  const candidates = [
    ".env.example",
    "apps/start/.env.example",
    "apps/start/.env.self-host.example",
    "deploy/production.env.example",
  ];
  const contracts = await Promise.all(candidates.map(async (candidate) => {
    const targetPath = path.join(repoRoot, candidate);
    try {
      const text = await fs.readFile(targetPath, "utf-8");
      return {
        source: candidate,
        variables: extractEnvVariables(text),
      };
    } catch {
      return undefined;
    }
  }));
  return contracts.filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
};

const readMigrationCounts = async (
  repoRoot: string,
): Promise<EvalGroundingSnapshot["migrations"]> => {
  const roots = [
    "packages/receipt-app/drizzle",
    "apps/start/zero/migrations",
    "src/database",
  ];
  const entries = await Promise.all(roots.map(async (root) => {
    const targetPath = path.join(repoRoot, root);
    try {
      const files = await fs.readdir(targetPath);
      return {
        root,
        count: files.filter((file) => file.endsWith(".sql") || file.endsWith(".ts")).length,
      };
    } catch {
      return {
        root,
        count: 0,
      };
    }
  }));
  return entries;
};

const readDeployTopology = async (repoRoot: string): Promise<ReadonlyArray<string>> => {
  const markers = [
    ["deploy", "deploy directory"],
    ["workers/markdown-converter", "cloudflare worker"],
    ["scripts/start-all.sh", "local supervisor"],
    ["scripts/deploy-all.sh", "railway deploy entrypoint"],
    ["docker-compose.postgres.yml", "local postgres compose"],
  ] as const;
  const result: string[] = [];
  for (const [relativePath, label] of markers) {
    try {
      await fs.access(path.join(repoRoot, relativePath));
      result.push(label);
    } catch {
      // ignore missing marker
    }
  }
  return result;
};

const git = async (cwd: string, args: ReadonlyArray<string>): Promise<string | undefined> => {
  try {
    const { stdout } = await execFileAsync("git", [...args], {
      cwd,
      encoding: "utf-8",
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
};

export const captureEvalGroundingSnapshot = async (input: {
  readonly repoRoot: string;
  readonly workspacePath?: string;
}): Promise<EvalGroundingSnapshot> => {
  const branchTarget = input.workspacePath ?? input.repoRoot;
  const [packageOwnership, buildGraph, testOwnership, envContracts, migrations, deployTopology, branch, head, status] =
    await Promise.all([
      readWorkspacePackages(input.repoRoot),
      readBuildGraph(input.repoRoot),
      readTestOwnership(input.repoRoot),
      readEnvContracts(input.repoRoot),
      readMigrationCounts(input.repoRoot),
      readDeployTopology(input.repoRoot),
      git(branchTarget, ["branch", "--show-current"]),
      git(branchTarget, ["rev-parse", "HEAD"]),
      git(branchTarget, ["status", "--porcelain=v1"]),
    ]);
  return {
    repoRoot: input.repoRoot,
    workspacePath: input.workspacePath,
    packageOwnership,
    buildGraph,
    testOwnership,
    envContracts,
    migrations,
    deployTopology,
    branch: {
      branch,
      head,
      dirty: Boolean(status?.trim()),
    },
  };
};

export const missingGroundingKeys = (
  snapshot: EvalGroundingSnapshot,
  requirements: {
    readonly ownership: boolean;
    readonly buildGraph: boolean;
    readonly testOwnership: boolean;
    readonly envContracts: boolean;
    readonly migrations: boolean;
    readonly deployTopology: boolean;
  },
): ReadonlyArray<string> => {
  const missing: string[] = [];
  if (requirements.ownership && snapshot.packageOwnership.length === 0) missing.push("packageOwnership");
  if (requirements.buildGraph && snapshot.buildGraph.length === 0) missing.push("buildGraph");
  if (requirements.testOwnership && snapshot.testOwnership.length === 0) missing.push("testOwnership");
  if (requirements.envContracts && snapshot.envContracts.length === 0) missing.push("envContracts");
  if (requirements.migrations && snapshot.migrations.every((entry) => entry.count === 0)) missing.push("migrations");
  if (requirements.deployTopology && snapshot.deployTopology.length === 0) missing.push("deployTopology");
  return missing;
};
