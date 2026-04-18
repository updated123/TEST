import fs from "node:fs/promises";
import path from "node:path";

import { evalScenarioSchema, type EvalScenario } from "./types";

export const DEFAULT_EVAL_SCENARIO_ROOT = "eval/scenarios";
export const DEFAULT_SOFTWARE_SCENARIO_ROOT = path.join(DEFAULT_EVAL_SCENARIO_ROOT, "software");
export const DEFAULT_COMPUTER_USE_SCENARIO_ROOT = path.join(DEFAULT_EVAL_SCENARIO_ROOT, "computer-use");

const isJsonFile = (value: string): boolean =>
  value.toLowerCase().endsWith(".json");

const pathExists = async (targetPath: string): Promise<boolean> => {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
};

const walkScenarioDir = async (dirPath: string): Promise<ReadonlyArray<string>> => {
  const entries = await fs.readdir(dirPath, { withFileTypes: true }).catch(() => []);
  const paths: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      paths.push(...await walkScenarioDir(entryPath));
      continue;
    }
    if (entry.isFile() && isJsonFile(entry.name)) {
      paths.push(entryPath);
    }
  }
  return paths.sort((left, right) => left.localeCompare(right));
};

const defaultScenarioSearchRoots = (repoRoot: string): ReadonlyArray<string> => [
  path.join(repoRoot, DEFAULT_SOFTWARE_SCENARIO_ROOT),
  path.join(repoRoot, DEFAULT_COMPUTER_USE_SCENARIO_ROOT),
];

export const resolveScenarioPath = async (input: {
  readonly repoRoot: string;
  readonly scenarioIdOrPath: string;
}): Promise<string> => {
  const trimmed = input.scenarioIdOrPath.trim();
  const explicitPath = path.isAbsolute(trimmed)
    ? trimmed
    : path.resolve(input.repoRoot, trimmed);
  if (await pathExists(explicitPath)) return explicitPath;

  for (const root of defaultScenarioSearchRoots(input.repoRoot)) {
    const directMatch = path.join(root, `${trimmed}.json`);
    if (await pathExists(directMatch)) return directMatch;
  }

  for (const root of defaultScenarioSearchRoots(input.repoRoot)) {
    for (const candidate of await walkScenarioDir(root)) {
      try {
        const parsed = evalScenarioSchema.parse(
          JSON.parse(await fs.readFile(candidate, "utf-8")),
        );
        if (parsed.id === trimmed) return candidate;
      } catch {
        continue;
      }
    }
  }

  throw new Error(`Unable to resolve eval scenario '${input.scenarioIdOrPath}'`);
};

export const loadEvalScenario = async (scenarioPath: string): Promise<EvalScenario> => {
  const raw = await fs.readFile(scenarioPath, "utf-8");
  return evalScenarioSchema.parse(JSON.parse(raw));
};

export const listEvalScenarioPaths = async (input: {
  readonly repoRoot: string;
  readonly scenarioDir?: string;
}): Promise<ReadonlyArray<string>> => {
  const scenarioDir = input.scenarioDir
    ? path.resolve(input.repoRoot, input.scenarioDir)
    : path.join(input.repoRoot, DEFAULT_EVAL_SCENARIO_ROOT);
  return walkScenarioDir(scenarioDir);
};

