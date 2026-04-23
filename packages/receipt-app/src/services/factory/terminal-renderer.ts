import type { LlmTextOptions } from "../../adapters/openai";
import type {
  FactoryTerminalRenderArtifact,
  FactoryTerminalRenderInput,
  FactoryTerminalRenderer,
} from "../factory-types";

const MAX_PROFILE_CHARS = 8_000;
const MAX_SOUL_CHARS = 4_000;
const MAX_FALLBACK_CHARS = 12_000;
const MAX_ARTIFACT_PREVIEW_CHARS = 3_000;
const MAX_EVIDENCE_ITEMS = 18;
const MAX_SCRIPT_ITEMS = 14;
const MAX_ARTIFACT_ITEMS = 8;

const clip = (value: string | undefined, max: number): string | undefined => {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.length > max ? `${trimmed.slice(0, Math.max(0, max - 3))}...` : trimmed;
};

const markdownFenceRe = /^```(?:markdown|md)?\s*([\s\S]*?)\s*```$/i;

const stripMarkdownFence = (value: string): string => {
  const trimmed = value.trim();
  const match = trimmed.match(markdownFenceRe);
  return (match?.[1] ?? trimmed).trim();
};

const renderArtifactSource = (artifact: FactoryTerminalRenderArtifact): string => {
  const preview = clip(artifact.contentPreview, MAX_ARTIFACT_PREVIEW_CHARS);
  return [
    `- ${artifact.label}`,
    `  - Ref: ${artifact.ref.kind}:${artifact.ref.ref}`,
    artifact.summary ? `  - Summary: ${artifact.summary}` : undefined,
    preview ? `  - Preview:\n${preview}` : undefined,
    artifact.contentTruncated ? "  - Preview was truncated." : undefined,
  ].filter(Boolean).join("\n");
};

const renderTerminalSource = (input: FactoryTerminalRenderInput): string =>
  [
    `Objective ID: ${input.objectiveId}`,
    `Title: ${input.title}`,
    input.prompt ? `Original user request:\n${input.prompt}` : undefined,
    `Mode: ${input.objectiveMode}`,
    `Status: ${input.status}`,
    `Summary: ${input.summary}`,
    input.blocker ? `Blocker: ${input.blocker}` : undefined,
    input.nextAction ? `Next action: ${input.nextAction}` : undefined,
    input.task
      ? [
          "Task:",
          `- Task ID: ${input.task.taskId}`,
          input.task.candidateId ? `- Candidate ID: ${input.task.candidateId}` : undefined,
          input.task.summary ? `- Task summary: ${input.task.summary}` : undefined,
          input.task.handoff ? `- Worker handoff: ${input.task.handoff}` : undefined,
          input.task.presentation?.inlineBody ? `- Presentation body:\n${input.task.presentation.inlineBody}` : undefined,
        ].filter(Boolean).join("\n")
      : undefined,
    input.report
      ? [
          "Investigation report:",
          `- Conclusion: ${input.report.conclusion}`,
          input.report.evidence.length
            ? [
                "- Evidence:",
                ...input.report.evidence.slice(0, MAX_EVIDENCE_ITEMS).map((item) =>
                  `  - ${item.title}: ${item.summary}${item.detail ? ` | ${item.detail}` : ""}`),
              ].join("\n")
            : undefined,
          input.report.disagreements.length
            ? [
                "- Disagreements or limitations:",
                ...input.report.disagreements.map((item) => `  - ${item}`),
              ].join("\n")
            : undefined,
          input.report.nextSteps.length
            ? [
                "- Next steps:",
                ...input.report.nextSteps.map((item) => `  - ${item}`),
              ].join("\n")
            : undefined,
          input.report.scriptsRun.length
            ? [
                "- Scripts run:",
                ...input.report.scriptsRun.slice(0, MAX_SCRIPT_ITEMS).map((item) =>
                  `  - ${item.status ?? "ok"}: ${item.command}${item.summary ? ` | ${item.summary}` : ""}`),
              ].join("\n")
            : undefined,
        ].filter(Boolean).join("\n")
      : undefined,
    input.artifacts.length
      ? [
          "Artifacts:",
          ...input.artifacts.slice(0, MAX_ARTIFACT_ITEMS).map(renderArtifactSource),
        ].join("\n")
      : undefined,
    `Deterministic fallback body, for source material only:\n${clip(input.fallbackBody, MAX_FALLBACK_CHARS) ?? input.summary}`,
  ].filter(Boolean).join("\n\n");

const renderStructureGuide = (input: FactoryTerminalRenderInput): string => {
  switch (input.objectiveMode) {
    case "investigation":
      return [
        "Preferred structure:",
        "1. Short answer",
        "2. Key findings or risks",
        "3. Evidence",
        "4. Immediate actions or next steps",
        "5. Limitations when confidence is incomplete",
      ].join("\n");
    case "delivery":
      return [
        "Preferred structure:",
        "1. What changed",
        "2. Why it matters",
        "3. Validation",
        "4. Remaining risk or follow-up",
      ].join("\n");
    default:
      return [
        "Preferred structure:",
        "1. Short answer",
        "2. Phased plan",
        "3. Decisions and tradeoffs",
        "4. Validation and rollout",
        "5. Open questions",
      ].join("\n");
  }
};

const renderFormattingGuide = (): string =>
  [
    "Formatting rules:",
    "- Use a short opening answer before any detailed sections.",
    "- Use concise Markdown headings only when they improve scanning.",
    "- Use flat bullets, not deeply nested lists.",
    "- Use tables only for comparisons, inventories, or phased plans with clear columns.",
    "- Keep sections tight and concrete; do not narrate workflow mechanics.",
  ].join("\n");

const renderDiagramGuide = (): string =>
  [
    "Diagram rules:",
    "- You may include at most one simple Mermaid diagram when it materially clarifies architecture, flow, rollout sequence, or responsibility boundaries.",
    "- Prefer Mermaid flowchart or sequenceDiagram syntax.",
    "- Keep diagrams small: about 4-8 nodes or steps.",
    "- Do not use a diagram for routine summaries, simple audits, or when bullets are clearer.",
    "- If Mermaid is unnecessary, do not force it.",
  ].join("\n");

const synthesisSystemPrompt = (input: FactoryTerminalRenderInput): string =>
  [
    "You synthesize completed Receipt Factory objective results into the final user-facing product chat answer.",
    "The worker and controller produced evidence; you compose the answer. Do not sound like workflow middleware.",
    "Use Markdown that renders cleanly in chat. Lead with the useful answer, then organize the evidence in the shape the user actually asked for.",
    "Use the active profile's PROFILE.md and SOUL.md as voice and judgment guidance. If the fallback body sounds like a receipt template, ignore its style.",
    "Never dump raw JSON, receipt payloads, or long command output. Summarize commands and preserve exact identifiers only when they materially help.",
    "Do not emit empty boilerplate sections such as Changed none, Proof none, Artifacts none, Disagreements none, or Remaining none.",
    "Do not duplicate a conclusion as both Conclusion and Handoff. Use natural section names for the task.",
    "For audits, rank risks, separate confirmed from inferred, include immediate remediation, and put gaps under Limitations.",
    "For plans, produce a concrete implementation plan with phases, decisions, checks, rollback, and open questions.",
    "For delivery work, summarize what changed, how it was validated, and any remaining risk.",
    "For blocked work, explain the blocker and the smallest unblock.",
    "If evidence is incomplete, say that plainly instead of overstating certainty.",
    renderStructureGuide(input),
    renderFormattingGuide(),
    renderDiagramGuide(),
    "",
    `Active profile: ${input.profile.label} (${input.profile.id})`,
    input.profile.soulBody ? `SOUL.md:\n${clip(input.profile.soulBody, MAX_SOUL_CHARS)}` : undefined,
    input.profile.promptBody ? `PROFILE.md:\n${clip(input.profile.promptBody, MAX_PROFILE_CHARS)}` : undefined,
  ].filter(Boolean).join("\n\n");

export const createFactoryTerminalRenderer = (input: {
  readonly llmText: (opts: LlmTextOptions) => Promise<string>;
}): FactoryTerminalRenderer =>
  async (renderInput) => {
    try {
      const rendered = stripMarkdownFence(await input.llmText({
        system: synthesisSystemPrompt(renderInput),
        user: renderTerminalSource(renderInput),
      }));
      return rendered || renderInput.fallbackBody;
    } catch (err) {
      console.error("factory terminal LLM renderer failed", err);
      return renderInput.fallbackBody;
    }
  };
