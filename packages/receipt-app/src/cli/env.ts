import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type Environment = NodeJS.ProcessEnv;

export type ReceiptCliEnvLoadResult = {
  readonly repoRoot?: string;
  readonly loadedFiles: ReadonlyArray<string>;
};

type ReceiptCliEnvLoadOptions = {
  readonly cwd?: string;
  readonly moduleDir?: string;
  readonly env?: Environment;
};

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

const isNonEmpty = (value: string | undefined): value is string =>
  typeof value === "string" && value.trim().length > 0;

const pathExists = (targetPath: string): boolean => {
  try {
    fs.accessSync(targetPath);
    return true;
  } catch {
    return false;
  }
};

const uniquePaths = (paths: ReadonlyArray<string | undefined>): ReadonlyArray<string> => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const candidate of paths) {
    if (!candidate) continue;
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    result.push(resolved);
  }
  return result;
};

const looksLikeReceiptRepoRoot = (dir: string): boolean =>
  pathExists(path.join(dir, "package.json"))
  && pathExists(path.join(dir, "packages", "receipt-app"))
  && pathExists(path.join(dir, "apps", "start"));

const findReceiptRepoRoot = (startDirs: ReadonlyArray<string>): string | undefined => {
  for (const startDir of uniquePaths(startDirs)) {
    let current = startDir;
    while (true) {
      if (looksLikeReceiptRepoRoot(current)) return current;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return undefined;
};

const parseEnvValue = (rawValue: string): string => {
  const value = rawValue.trim();
  if (!value) return "";

  if (value.startsWith("\"")) {
    const end = value.lastIndexOf("\"");
    const quoted = end > 0 ? value.slice(1, end) : value.slice(1);
    return quoted.replace(/\\([nrt"\\])/g, (_, escaped: string) => {
      switch (escaped) {
        case "n":
          return "\n";
        case "r":
          return "\r";
        case "t":
          return "\t";
        default:
          return escaped;
      }
    });
  }

  if (value.startsWith("'")) {
    const end = value.lastIndexOf("'");
    return end > 0 ? value.slice(1, end) : value.slice(1);
  }

  return value.replace(/\s+#.*$/, "").trim();
};

const parseEnvFile = (filePath: string): ReadonlyArray<readonly [string, string]> => {
  const content = fs.readFileSync(filePath, "utf-8");
  const entries: Array<readonly [string, string]> = [];

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;

    const [, key, rawValue] = match;
    entries.push([key, parseEnvValue(rawValue ?? "")]);
  }

  return entries;
};

const localEnvFilesForRepo = (repoRoot: string): ReadonlyArray<string> => [
  path.join(repoRoot, ".env"),
  path.join(repoRoot, ".env.local"),
  path.join(repoRoot, "apps", "start", ".env"),
  path.join(repoRoot, "apps", "start", ".env.local"),
];

export const loadReceiptCliEnv = (
  options: ReceiptCliEnvLoadOptions = {},
): ReceiptCliEnvLoadResult => {
  const env = options.env ?? process.env;
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const moduleDir = path.resolve(options.moduleDir ?? MODULE_DIR);
  const repoRoot = findReceiptRepoRoot([cwd, moduleDir]);
  if (!repoRoot) return { loadedFiles: [] };

  const protectedKeys = new Set(
    Object.entries(env)
      .filter(([, value]) => isNonEmpty(value))
      .map(([key]) => key),
  );
  const loadedFiles: string[] = [];

  // Keep the same repo/app env-file order used by start-all and validate-stack.
  // Later files override earlier files, while already-exported shell values win.
  for (const envFile of localEnvFilesForRepo(repoRoot)) {
    if (!pathExists(envFile)) continue;
    loadedFiles.push(envFile);
    for (const [key, value] of parseEnvFile(envFile)) {
      if (protectedKeys.has(key)) continue;
      env[key] = value;
    }
  }

  return {
    repoRoot,
    loadedFiles,
  };
};
