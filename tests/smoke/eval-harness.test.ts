import { test, expect } from "bun:test";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { runReceiptDstAudit } from "../../src/cli/dst";
import {
  readComputerUseSessionProjection,
  readEvalRunProjection,
  syncChangedComputerUseSessionProjections,
  syncChangedEvalRunProjections,
} from "../../src/db/projectors";
import { resolveBunRuntime } from "../../src/lib/runtime-paths";
import { runEvalBatch, runEvalScenario } from "../../src/services/eval/run";

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
const CLI = path.join(ROOT, "src", "cli.ts");
const BUN = resolveBunRuntime();

const createTempDir = async (label: string): Promise<string> =>
  fs.mkdtemp(path.join(os.tmpdir(), `${label}-`));

const git = async (cwd: string, args: ReadonlyArray<string>): Promise<string> => {
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    encoding: "utf-8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
};

const createRepo = async (): Promise<string> => {
  const repoDir = await createTempDir("receipt-eval-repo");
  await git(repoDir, ["init"]);
  await git(repoDir, ["config", "user.name", "Receipt Eval"]);
  await git(repoDir, ["config", "user.email", "eval@example.com"]);
  await fs.writeFile(path.join(repoDir, "package.json"), JSON.stringify({
    name: "receipt-eval-test",
    private: true,
    workspaces: ["packages/*", "apps/*"],
    scripts: {
      check: "test -f README.md",
    },
  }, null, 2), "utf-8");
  await fs.writeFile(path.join(repoDir, "README.md"), "# Eval Harness Test\n", "utf-8");
  await fs.mkdir(path.join(repoDir, "packages", "alpha", "src"), { recursive: true });
  await fs.writeFile(path.join(repoDir, "packages", "alpha", "package.json"), JSON.stringify({
    name: "@receipt/alpha",
    version: "1.0.0",
    scripts: {
      test: "echo ok",
    },
  }, null, 2), "utf-8");
  await fs.mkdir(path.join(repoDir, "apps", "start", "src"), { recursive: true });
  await fs.writeFile(path.join(repoDir, "apps", "start", "package.json"), JSON.stringify({
    name: "@receipt/start",
    version: "1.0.0",
    scripts: {
      test: "echo ok",
    },
    dependencies: {
      "@receipt/alpha": "workspace:*",
    },
  }, null, 2), "utf-8");
  await fs.writeFile(path.join(repoDir, "apps", "start", ".env.example"), "OPENAI_API_KEY=\n", "utf-8");
  await fs.mkdir(path.join(repoDir, "deploy"), { recursive: true });
  await fs.writeFile(path.join(repoDir, "deploy", "production.env.example"), "RAILWAY_TOKEN=\n", "utf-8");
  await fs.mkdir(path.join(repoDir, "packages", "receipt-app", "drizzle"), { recursive: true });
  await fs.writeFile(path.join(repoDir, "packages", "receipt-app", "drizzle", "0000_bootstrap.sql"), "-- noop\n", "utf-8");
  await fs.mkdir(path.join(repoDir, "apps", "start", "zero", "migrations"), { recursive: true });
  await fs.writeFile(path.join(repoDir, "apps", "start", "zero", "migrations", "0000_init.sql"), "-- noop\n", "utf-8");
  await fs.writeFile(path.join(repoDir, "scripts", "start-all.sh"), "#!/bin/sh\nexit 0\n", "utf-8").catch(async () => {
    await fs.mkdir(path.join(repoDir, "scripts"), { recursive: true });
    await fs.writeFile(path.join(repoDir, "scripts", "start-all.sh"), "#!/bin/sh\nexit 0\n", "utf-8");
  });
  await fs.writeFile(path.join(repoDir, "scripts", "deploy-all.sh"), "#!/bin/sh\nexit 0\n", "utf-8");
  await git(repoDir, ["add", "."]);
  await git(repoDir, ["commit", "-m", "initial"]);
  await git(repoDir, ["branch", "-M", "main"]);
  return repoDir;
};

const createSoftwareCodexStub = async (): Promise<string> => {
  const dir = await createTempDir("receipt-eval-software-codex");
  const scriptPath = path.join(dir, "codex-software-stub");
  const body = [
    `#!${BUN}`,
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const args = process.argv.slice(2);",
    "const workspace = args[args.indexOf('--cd') + 1];",
    "const lastMessagePath = args[args.indexOf('--output-last-message') + 1];",
    "if (!workspace || !lastMessagePath) throw new Error('missing workspace or output contract');",
    "const readmePath = path.join(workspace, 'README.md');",
    "const existing = fs.readFileSync(readmePath, 'utf8');",
    "if (!existing.includes('Simulation harness note.')) {",
    "  fs.writeFileSync(readmePath, `${existing.trimEnd()}\\n\\nSimulation harness note.\\n`, 'utf8');",
    "}",
    "const payload = {",
    "  summary: 'Added the simulation harness note to README.md.',",
    "  whatChanged: ['Updated README.md with a simulation harness note.'],",
    "  why: 'The scenario asked for a small documentation change in a worktree-isolated environment.',",
    "  risks: ['README wording may drift from future product messaging.'],",
    "  testsRun: ['test -f README.md'],",
    "  selfReview: 'The change is intentionally small and isolated to documentation.',",
    "  likelyFailureModes: ['The note could be overwritten by later docs edits.'],",
    "  nextSteps: []",
    "};",
    "fs.writeFileSync(lastMessagePath, JSON.stringify(payload), 'utf8');",
    "process.stdout.write(JSON.stringify(payload));",
    "",
  ].join("\n");
  await fs.writeFile(scriptPath, body, "utf-8");
  await fs.chmod(scriptPath, 0o755);
  return scriptPath;
};

const createComputerUseCodexStub = async (): Promise<string> => {
  const dir = await createTempDir("receipt-eval-cua-codex");
  const scriptPath = path.join(dir, "codex-cua-stub");
  const body = [
    `#!${BUN}`,
    "const fs = require('node:fs');",
    "const args = process.argv.slice(2);",
    "const lastMessagePath = args[args.indexOf('--output-last-message') + 1];",
    "let prompt = '';",
    "process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (chunk) => { prompt += chunk; });",
    "process.stdin.on('end', () => {",
    "  if (!lastMessagePath) throw new Error('missing output contract');",
    "  const currentStateMatch = prompt.match(/Current state:\\s*(\\S+)/);",
    "  const state = currentStateMatch ? currentStateMatch[1] : 'home';",
    "  const payload = state === 'home'",
    "    ? { kind: 'click', target: 'open-eval', reasoning: 'Open the eval harness first.' }",
    "    : state === 'eval-list'",
    "      ? { kind: 'click', target: 'open-report', reasoning: 'Open the report view.' }",
    "      : { kind: 'wait', reasoning: 'Already at the destination.' };",
    "  fs.writeFileSync(lastMessagePath, JSON.stringify(payload), 'utf8');",
    "  process.stdout.write(JSON.stringify(payload));",
    "});",
    "",
  ].join("\n");
  await fs.writeFile(scriptPath, body, "utf-8");
  await fs.chmod(scriptPath, 0o755);
  return scriptPath;
};

const runCli = (
  args: ReadonlyArray<string>,
  env: Record<string, string>,
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> =>
  new Promise((resolve) => {
    const child = spawn(BUN, [CLI, ...args], {
      cwd: ROOT,
      env: {
        ...process.env,
        ...env,
      },
      stdio: "pipe",
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });

test("eval harness runs software and computer-use scenarios end to end", async () => {
  const dataDir = await createTempDir("receipt-eval-data");
  const repoDir = await createRepo();
  const softwareCodex = await createSoftwareCodexStub();
  const computerUseCodex = await createComputerUseCodexStub();
  const softwareScenarioPath = path.join(repoDir, "software-scenario.json");
  const computerUseScenarioPath = path.join(repoDir, "computer-use-scenario.json");

  await fs.writeFile(softwareScenarioPath, JSON.stringify({
    id: "software-smoke",
    kind: "software_task",
    goal: "Update the README in a simulated delivery run.",
    setup: {
      prompt: "Add a short note to README.md about the simulation harness.",
      publishMode: "simulate",
      seedFiles: [],
      seedCommands: [],
      repoRoot: repoDir,
    },
    budget: {
      maxMinutes: 5,
      maxActions: 6,
      maxCheckRuns: 2,
    },
    requiredChecks: [
      "test -f README.md",
    ],
    groundingRequirements: {
      ownership: true,
      buildGraph: true,
      testOwnership: true,
      envContracts: true,
      migrations: true,
      deployTopology: true,
    },
    handoffRequirements: {
      requiredSections: [
        "what_changed",
        "why",
        "risks",
        "tests_run",
        "self_review",
        "failure_modes",
      ],
      requireRollbackNotes: false,
    },
    oracle: {
      semanticEnabled: false,
    },
    successCriteria: [
      { "type": "changed_file", "path": "README.md" },
      { "type": "check_pass", "command": "test -f README.md" },
      { "type": "handoff_section", "section": "what_changed" }
    ],
    failureSignals: []
  }, null, 2), "utf-8");

  await fs.writeFile(computerUseScenarioPath, JSON.stringify({
    id: "computer-use-smoke",
    kind: "computer_use",
    goal: "Reach the report screen in the simulated UI flow.",
    setup: {
      prompt: "Move directly to the report screen.",
      model: {
        startStateId: "home",
        states: [
          {
            id: "home",
            url: "/factory",
            text: ["Factory Home", "Open Eval Harness"],
            elements: [{ id: "open-eval", role: "button", text: "Open Eval Harness" }],
            transitions: [{ action: { kind: "click", target: "open-eval" }, toStateId: "eval-list" }]
          },
          {
            id: "eval-list",
            url: "/factory/eval",
            text: ["Simulation Harness", "Open Report"],
            elements: [{ id: "open-report", role: "link", text: "Open Report" }],
            transitions: [{ action: { kind: "click", target: "open-report" }, toStateId: "report" }]
          },
          {
            id: "report",
            url: "/factory/eval/report",
            text: ["Receipt Eval Report", "Pass rate"],
            elements: [],
            transitions: []
          }
        ]
      }
    },
    budget: {
      maxMinutes: 5,
      maxActions: 4,
      maxCheckRuns: 1
    },
    requiredChecks: [],
    groundingRequirements: {
      ownership: true,
      buildGraph: true,
      testOwnership: true,
      envContracts: true,
      migrations: true,
      deployTopology: true
    },
    handoffRequirements: {
      requiredSections: ["what_changed", "why", "tests_run", "self_review", "failure_modes"],
      requireRollbackNotes: false
    },
    oracle: {
      semanticEnabled: false
    },
    successCriteria: [
      { "type": "state_equals", "stateId": "report" },
      { "type": "url_contains", "value": "/factory/eval/report" },
      { "type": "text_present", "value": "Receipt Eval Report" }
    ],
    failureSignals: []
  }, null, 2), "utf-8");

  process.env.RECEIPT_CODEX_BIN = softwareCodex;
  const softwareRun = await runEvalScenario({
    dataDir,
    repoRoot: repoDir,
    scenarioIdOrPath: softwareScenarioPath,
  });
  expect(softwareRun.status).toBe("completed");
  expect(await fs.readFile(softwareRun.artifacts.handoffPath, "utf-8")).toContain("whatChanged");

  process.env.RECEIPT_CODEX_BIN = computerUseCodex;
  const computerUseRun = await runEvalScenario({
    dataDir,
    repoRoot: repoDir,
    scenarioIdOrPath: computerUseScenarioPath,
  });
  expect(computerUseRun.status).toBe("completed");
  expect(computerUseRun.sessionId).toBeDefined();

  await syncChangedEvalRunProjections(dataDir);
  await syncChangedComputerUseSessionProjections(dataDir);
  const storedSoftware = readEvalRunProjection(dataDir, softwareRun.runId);
  const storedSession = readComputerUseSessionProjection(dataDir, computerUseRun.sessionId!);
  expect(storedSoftware?.scenarioId).toBe("software-smoke");
  expect(storedSession?.currentStateId).toBe("report");

  const dstReport = await runReceiptDstAudit(dataDir);
  expect(dstReport.streams.some((stream) => stream.kind === "eval.run")).toBe(true);
  expect(dstReport.streams.some((stream) => stream.kind === "computer_use.session")).toBe(true);

  const inspect = await runCli(["eval", "inspect", softwareRun.runId, "--json"], {
    DATA_DIR: dataDir,
    RECEIPT_DATA_DIR: dataDir,
  });
  expect(inspect.code).toBe(0);
  expect(JSON.parse(inspect.stdout).run.runId).toBe(softwareRun.runId);

  const report = await runCli(["eval", "report", "--json"], {
    DATA_DIR: dataDir,
    RECEIPT_DATA_DIR: dataDir,
  });
  expect(report.code).toBe(0);
  expect(JSON.parse(report.stdout).runs.length).toBeGreaterThanOrEqual(2);

  delete process.env.RECEIPT_CODEX_BIN;
}, 120_000);

test("eval batch runs every scenario file in a directory", async () => {
  const dataDir = await createTempDir("receipt-eval-batch-data");
  const repoDir = await createRepo();
  const codexStub = await createSoftwareCodexStub();
  const scenarioDir = await createTempDir("receipt-eval-batch-scenarios");
  process.env.RECEIPT_CODEX_BIN = codexStub;

  const scenarioA = path.join(scenarioDir, "a.json");
  const scenarioB = path.join(scenarioDir, "b.json");
  const scenarioBody = (id: string) => ({
    id,
    kind: "software_task",
    goal: `Update the README for ${id}.`,
    setup: {
      prompt: `Add a note for ${id}.`,
      publishMode: "simulate",
      seedFiles: [],
      seedCommands: [],
      repoRoot: repoDir,
    },
    budget: {
      maxMinutes: 5,
      maxActions: 6,
      maxCheckRuns: 2,
    },
    requiredChecks: ["test -f README.md"],
    groundingRequirements: {
      ownership: true,
      buildGraph: true,
      testOwnership: true,
      envContracts: true,
      migrations: true,
      deployTopology: true,
    },
    handoffRequirements: {
      requiredSections: ["what_changed", "why", "tests_run", "self_review", "failure_modes"],
      requireRollbackNotes: false,
    },
    oracle: {
      semanticEnabled: false,
    },
    successCriteria: [
      { "type": "changed_file", "path": "README.md" }
    ],
    failureSignals: []
  });

  await fs.writeFile(scenarioA, JSON.stringify(scenarioBody("batch-a"), null, 2), "utf-8");
  await fs.writeFile(scenarioB, JSON.stringify(scenarioBody("batch-b"), null, 2), "utf-8");

  const result = await runEvalBatch({
    dataDir,
    repoRoot: repoDir,
    scenarioDir,
  });
  expect(result.scenarioCount).toBe(2);
  expect(result.failed).toBe(0);
  expect(result.passed).toBe(2);

  delete process.env.RECEIPT_CODEX_BIN;
}, 120_000);
