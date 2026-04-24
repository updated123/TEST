import { describe, expect, it } from "bun:test";

import {
  normalizeExecutionScriptsRun,
  normalizeInvestigationReport,
  normalizeInvestigationSemanticResult,
} from "./result-contracts";

describe("investigation semantic result normalization", () => {
  it("replaces visibly truncated finding summaries with the conclusion", () => {
    const result = normalizeInvestigationSemanticResult({
      status: "answered",
      conclusion: "The top-level package name in package.json is receipt.",
      findings: [{
        title: "Package name",
        summary: "`package.json` reports `",
        confidence: "confirmed",
        evidenceRefLabels: ["command:node package read"],
      }],
      uncertainties: [],
      nextAction: null,
    });

    expect(result?.findings[0]?.summary).toBe("The top-level package name in package.json is receipt.");
  });

  it("keeps complete finding summaries", () => {
    const result = normalizeInvestigationSemanticResult({
      status: "answered",
      conclusion: "The top-level package name in package.json is receipt.",
      answer: "Package name: receipt.",
      findings: [{
        title: "Package name",
        summary: "package.json reports receipt.",
        confidence: "confirmed",
        evidenceRefLabels: ["command:node package read"],
      }],
      uncertainties: [],
      nextAction: null,
    });

    expect(result?.findings[0]?.summary).toBe("package.json reports receipt.");
    expect(result?.answer).toBe("Package name: receipt.");
  });

  it("preserves exact script and evidence commands", () => {
    const command = "aws ec2 describe-security-groups --profile default --query "
      + "'SecurityGroups[].{GroupId:GroupId,VpcId:VpcId,Ingress:IpPermissions}' "
      + Array.from({ length: 35 }, () => "--output json").join(" ");

    const scriptsRun = normalizeExecutionScriptsRun([{
      command,
      summary: "Captured security group exposure.",
      status: "ok",
    }]);
    const report = normalizeInvestigationReport({
      conclusion: "Captured security group exposure.",
      evidence: [],
      evidenceRecords: [{
        objective_id: "objective_test",
        task_id: "task_01",
        timestamp: 123,
        tool_name: "aws_cli",
        command_or_api: command,
        inputs: { profile: "default" },
        outputs: { status: "ok" },
        summary_metrics: { groups: 0 },
      }],
      scriptsRun: [{
        command,
        summary: "Captured security group exposure.",
        status: "ok",
      }],
    }, "Captured security group exposure.");

    expect(command.length).toBeGreaterThan(280);
    expect(scriptsRun[0]?.command).toBe(command);
    expect(report.scriptsRun[0]?.command).toBe(command);
    expect(report.evidenceRecords?.[0]?.command_or_api).toBe(command);
    expect(report.scriptsRun[0]?.command).not.toContain("…");
  });
});
