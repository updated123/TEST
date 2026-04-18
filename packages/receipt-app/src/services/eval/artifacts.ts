import fs from "node:fs/promises";
import path from "node:path";

export const evalRunArtifactPaths = (dataDir: string, runId: string) => {
  const root = path.join(dataDir, "eval", "runs", runId);
  return {
    root,
    runJsonPath: path.join(root, "eval-run.json"),
    reportPath: path.join(root, "eval-report.md"),
    oraclePath: path.join(root, "oracle-results.json"),
    groundingPath: path.join(root, "grounding-snapshot.json"),
    handoffPath: path.join(root, "handoff.json"),
    timelinePath: path.join(root, "timeline.json"),
    promptPath: path.join(root, "prompt.md"),
    lastMessagePath: path.join(root, "last-message.json"),
    stdoutPath: path.join(root, "stdout.log"),
    stderrPath: path.join(root, "stderr.log"),
    schemaPath: path.join(root, "output.schema.json"),
    scenarioCopyPath: path.join(root, "scenario.json"),
    computerUseRoot: path.join(root, "computer-use"),
  };
};

export const evalRunPathsForDisplay = (
  input: ReturnType<typeof evalRunArtifactPaths>,
): ReadonlyArray<{ readonly label: string; readonly path: string }> => ([
  { label: "Run JSON", path: input.runJsonPath },
  { label: "Report", path: input.reportPath },
  { label: "Oracle", path: input.oraclePath },
  { label: "Grounding", path: input.groundingPath },
  { label: "Handoff", path: input.handoffPath },
  { label: "Timeline", path: input.timelinePath },
  { label: "Prompt", path: input.promptPath },
  { label: "Stdout", path: input.stdoutPath },
  { label: "Stderr", path: input.stderrPath },
]);

export const ensureEvalArtifactRoot = async (dataDir: string, runId: string) => {
  const paths = evalRunArtifactPaths(dataDir, runId);
  await fs.mkdir(paths.root, { recursive: true });
  return paths;
};
