import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "bun:test";

import {
  buildScriptRunEvidenceRecords,
  extractInvestigationHelperEvidence,
  isDirectInvestigationEvidenceCommand,
} from "./investigation-results";

const tempDirs: string[] = [];

const makeTempWorkspace = async (): Promise<string> => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "receipt-investigation-results-"));
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe("investigation helper evidence extraction", () => {
  it("builds structured records from worker-reported scripts when telemetry records are missing", () => {
    const records = buildScriptRunEvidenceRecords({
      objectiveId: "objective_test",
      taskId: "task_01",
      timestamp: 1000,
      scriptsRun: [{
        command: "python3 skills/factory-helper-runtime/runner.py run --provider aws --json aws_account_scope -- --profile default",
        summary: "Captured the active AWS caller identity and CLI profile context.",
        status: "ok",
      }],
    });

    expect(records).toHaveLength(1);
    expect(records[0]?.tool_name).toBe("worker_reported_script_run");
    expect(records[0]?.command_or_api).toContain("aws_account_scope");
    expect(records[0]?.outputs.summary).toContain("caller identity");
    expect(records[0]?.summary_metrics.script_count).toBe(1);
  });

  it("classifies bootstrap reads separately from evidence-producing commands", () => {
    expect(isDirectInvestigationEvidenceCommand("sed -n '1,220p' .receipt/factory/task_06.context.md")).toBe(false);
    expect(isDirectInvestigationEvidenceCommand("sed -n '1,260p' .receipt/factory/task_06.context-pack.json")).toBe(false);
    expect(isDirectInvestigationEvidenceCommand("rg -n 'AuthenticationMiddleware|router.GET' server drip -S")).toBe(true);
    expect(isDirectInvestigationEvidenceCommand("nl -ba server/server.go | sed -n '404,430p'")).toBe(true);
  });

  it("does not treat packet/bootstrap Python probes as direct investigation evidence", async () => {
    const workspacePath = await makeTempWorkspace();
    const stdoutEvent = {
      type: "item.completed",
      item: {
        type: "command_execution",
        command: "/usr/bin/zsh -lc \"python3 - <<'PY'\nimport json\nobj=json.load(open('.receipt/factory/task_01.context-pack.json'))\nprint(obj.get('primaryEvidencePath'))\nPY\"",
        aggregated_output: "prompt Run a deep read-only infrastructure and repo audit. Find evidence.\n",
        exit_code: 0,
      },
    };

    const evidence = await extractInvestigationHelperEvidence({
      workspacePath,
      telemetry: { stdout: `${JSON.stringify(stdoutEvent)}\n` },
      objectiveId: "objective_test",
      taskId: "task_01",
      strictHelperEvidence: true,
    });

    expect(evidence.summary).toBeUndefined();
    expect(evidence.evidence).toHaveLength(0);
    expect(evidence.evidenceRecords).toHaveLength(0);
    expect(evidence.scriptsRun).toHaveLength(0);
  });

  it("keeps AWS-directed Python probes as direct investigation evidence", async () => {
    const workspacePath = await makeTempWorkspace();
    const stdoutEvent = {
      type: "item.completed",
      item: {
        type: "command_execution",
        command: "/usr/bin/zsh -lc \"python3 - <<'PY'\nimport subprocess\nprint(subprocess.check_output(['aws','sts','get-caller-identity']))\nPY\"",
        aggregated_output: "{\"Account\":\"123456789012\",\"Arn\":\"arn:aws:iam::123456789012:user/test\"}",
        exit_code: 0,
      },
    };

    const evidence = await extractInvestigationHelperEvidence({
      workspacePath,
      telemetry: { stdout: `${JSON.stringify(stdoutEvent)}\n` },
      objectiveId: "objective_test",
      taskId: "task_01",
      strictHelperEvidence: true,
    });

    expect(evidence.evidenceRecords).toHaveLength(1);
    expect(evidence.scriptsRun[0]?.status).toBe("ok");
    expect(evidence.scriptsRun[0]?.summary).toContain("123456789012");
  });

  it("keeps repo inspection commands as direct investigation evidence", async () => {
    const workspacePath = await makeTempWorkspace();
    const command = "/usr/bin/zsh -lc \"rg -n 'auth|login|logout' drip server | sed -n '1,80p'\"";
    const stdoutEvent = {
      type: "item.completed",
      item: {
        type: "command_execution",
        command,
        aggregated_output: "drip/api.gen.go:42:router.HandleFunc(\"/tokens\", createToken)\n",
        exit_code: 0,
      },
    };

    const evidence = await extractInvestigationHelperEvidence({
      workspacePath,
      telemetry: { stdout: `${JSON.stringify(stdoutEvent)}\n` },
      objectiveId: "objective_test",
      taskId: "task_01",
      strictHelperEvidence: false,
    });

    expect(evidence.evidenceRecords).toHaveLength(1);
    expect(evidence.evidenceRecords[0]?.tool_name).toBe("repo_inspection_command");
    expect(evidence.scriptsRun[0]?.command).toBe(command);
    expect(evidence.scriptsRun[0]?.summary).toContain("router.HandleFunc");
  });

  it("does not treat packet context reads as repo evidence", async () => {
    const workspacePath = await makeTempWorkspace();
    const stdoutEvent = {
      type: "item.completed",
      item: {
        type: "command_execution",
        command: "/usr/bin/zsh -lc \"sed -n '1,120p' .receipt/factory/task_01.context.md\"",
        aggregated_output: "# Factory Task Context Summary\n",
        exit_code: 0,
      },
    };

    const evidence = await extractInvestigationHelperEvidence({
      workspacePath,
      telemetry: { stdout: `${JSON.stringify(stdoutEvent)}\n` },
      objectiveId: "objective_test",
      taskId: "task_01",
      strictHelperEvidence: false,
    });

    expect(evidence.evidenceRecords).toHaveLength(0);
    expect(evidence.scriptsRun).toHaveLength(0);
  });

  it("preserves exact long direct evidence commands", async () => {
    const workspacePath = await makeTempWorkspace();
    const longQuery = "SecurityGroups[].{GroupId:GroupId,VpcId:VpcId,Ingress:IpPermissions}"
      + ".PublicExposure".repeat(40);
    const command = `/usr/bin/zsh -lc "aws ec2 describe-security-groups --profile default --query '${longQuery}' --output json"`;
    const stdoutEvent = {
      type: "item.completed",
      item: {
        type: "command_execution",
        command,
        aggregated_output: "{\"SecurityGroups\":[]}",
        exit_code: 0,
      },
    };

    const evidence = await extractInvestigationHelperEvidence({
      workspacePath,
      telemetry: { stdout: `${JSON.stringify(stdoutEvent)}\n` },
      objectiveId: "objective_test",
      taskId: "task_01",
      strictHelperEvidence: true,
    });

    expect(command.length).toBeGreaterThan(280);
    expect(evidence.scriptsRun[0]?.command).toBe(command);
    expect(evidence.scriptsRun[0]?.command).not.toContain("…");
    expect(evidence.evidenceRecords[0]?.command_or_api).toBe(command);
  });

  it("recovers helper scriptsRun from task stdout telemetry", async () => {
    const workspacePath = await makeTempWorkspace();
    const helperOutput = {
      status: "ok",
      summary: "Captured account scope.",
      artifacts: [],
      evidenceRecords: [
        {
          objective_id: "objective_test",
          task_id: "task_01",
          timestamp: 123,
          tool_name: "factory_helper_runner",
          command_or_api: "runner.py run aws_account_scope",
          inputs: { helper_id: "aws_account_scope" },
          outputs: { status: "ok" },
          summary_metrics: { status: "ok" },
        },
      ],
      scriptsRun: [
        {
          command: "python3 skills/factory-helper-runtime/runner.py run --provider aws --json aws_account_scope",
          summary: "Captured account scope.",
          status: "ok",
        },
      ],
    };
    const failedHelperOutput = {
      status: "error",
      summary: "Helper failed before emitting runtime-validated output.",
      artifacts: [],
      errors: ["missing required runtime identity"],
    };
    const failedStdoutEvent = {
      type: "item.completed",
      item: {
        type: "command_execution",
        command: "/usr/bin/zsh -lc 'python3 skills/factory-helper-runtime/runner.py run --provider aws --json aws_account_scope'",
        aggregated_output: JSON.stringify(failedHelperOutput),
        exit_code: 1,
      },
    };
    const stdoutEvent = {
      type: "item.completed",
      item: {
        type: "command_execution",
        command: "/usr/bin/zsh -lc 'python3 skills/factory-helper-runtime/runner.py run --provider aws --json aws_account_scope'",
        aggregated_output: JSON.stringify(helperOutput),
        exit_code: 0,
      },
    };

    const evidence = await extractInvestigationHelperEvidence({
      workspacePath,
      telemetry: { stdout: `${JSON.stringify(failedStdoutEvent)}\n${JSON.stringify(stdoutEvent)}` },
      objectiveId: "objective_test",
      taskId: "task_01",
      strictHelperEvidence: true,
    });

    expect(evidence.summary).toBe("Captured account scope.");
    expect(evidence.scriptsRun).toHaveLength(2);
    expect(evidence.scriptsRun[0]?.status).toBe("error");
    expect(evidence.scriptsRun[1]?.command).toContain("aws_account_scope");
    expect(evidence.evidenceRecords).toHaveLength(1);
  });

  it("preserves exact long helper fallback commands", async () => {
    const workspacePath = await makeTempWorkspace();
    const command = "/usr/bin/zsh -lc 'python3 skills/factory-helper-runtime/runner.py run --provider aws --json aws_internet_exposure_inventory -- --profile default --all-regions --output-dir .receipt/factory/evidence --include-security-groups --include-load-balancers --include-route-tables --include-extra-public-edge-inventory'";
    const helperOutput = {
      status: "error",
      summary: "Helper failed before emitting runtime-validated output.",
      artifacts: [],
      errors: ["simulated helper failure"],
    };
    const stdoutEvent = {
      type: "item.completed",
      item: {
        type: "command_execution",
        command,
        aggregated_output: JSON.stringify(helperOutput),
        exit_code: 1,
      },
    };

    const evidence = await extractInvestigationHelperEvidence({
      workspacePath,
      telemetry: { stdout: `${JSON.stringify(stdoutEvent)}\n` },
      objectiveId: "objective_test",
      taskId: "task_01",
      strictHelperEvidence: true,
    });

    expect(command.length).toBeGreaterThan(280);
    expect(evidence.scriptsRun[0]?.status).toBe("error");
    expect(evidence.scriptsRun[0]?.command).toBe(command);
    expect(evidence.scriptsRun[0]?.command).not.toContain("…");
  });
});
