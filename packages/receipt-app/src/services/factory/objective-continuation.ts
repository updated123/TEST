const trimText = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const clipMiddle = (value: string, maxChars: number): string => {
  if (value.length <= maxChars) return value;
  const headChars = Math.max(0, Math.floor(maxChars * 0.62));
  const tailChars = Math.max(0, maxChars - headChars - 34);
  return `${value.slice(0, headChars).trimEnd()}\n[...truncated for token budget...]\n${value.slice(value.length - tailChars).trimStart()}`;
};

export const buildFactoryContinuationPrompt = (input: {
  readonly originalPrompt: string;
  readonly followUpPrompt: string;
  readonly originalTitle?: string;
  readonly maxOriginalChars?: number;
  readonly maxFollowUpChars?: number;
}): string => {
  const originalPrompt = trimText(input.originalPrompt) ?? "No original objective prompt was recorded.";
  const followUpPrompt = trimText(input.followUpPrompt) ?? "Continue the prior objective.";
  const originalTitle = trimText(input.originalTitle);
  return [
    "Continue an existing Factory objective.",
    "",
    ...(originalTitle ? ["Original objective title:", originalTitle, ""] : []),
    "Original objective:",
    clipMiddle(originalPrompt, input.maxOriginalChars ?? 4_000),
    "",
    "Operator follow-up / steering note:",
    clipMiddle(followUpPrompt, input.maxFollowUpChars ?? 2_000),
    "",
    "Continuation rules:",
    "- Treat the original objective as the source of truth; the follow-up note narrows or corrects it, not replaces it.",
    "- Preserve requested output shape, acceptance criteria, repo/tool context, and evidence requirements from the original objective unless the follow-up explicitly changes them.",
    "- Use prior receipts and memory as hints only; verify against current repo, task, receipt, or tool evidence before the final answer.",
  ].join("\n");
};

export const buildFactoryInterventionGuidance = (input: {
  readonly action: "react" | "steer" | "follow_up";
  readonly message: string;
  readonly originalPrompt?: string;
  readonly originalTitle?: string;
  readonly objectiveMode?: "delivery" | "investigation";
  readonly maxMessageChars?: number;
  readonly maxOriginalChars?: number;
}): string => {
  const message = trimText(input.message) ?? "Continue with corrected operator guidance.";
  const originalPrompt = trimText(input.originalPrompt);
  const originalTitle = trimText(input.originalTitle);
  const label = input.action === "follow_up"
    ? "Follow-up"
    : input.action === "steer"
      ? "Steer"
      : "React";
  const modeGuidance = input.objectiveMode === "investigation"
    ? [
        "- Prefer current repo/tool evidence over memory. Do not present packet, context-pack, memory-script, or skill/bootstrap reads as proof.",
        "- Once the required evidence and requested output shape are satisfied, stop exploring and synthesize the final answer.",
      ]
    : [
        "- Preserve the requested behavior, changed-file scope, validation plan, and final handoff shape unless this note explicitly changes them.",
        "- Before finalizing, map the result back to the original objective and call out any remaining gaps.",
      ];
  return [
    `${label} intervention:`,
    clipMiddle(message, input.maxMessageChars ?? 1_600),
    "",
    ...(originalTitle ? ["Original objective title:", originalTitle, ""] : []),
    ...(originalPrompt
      ? [
          "Original objective excerpt:",
          clipMiddle(originalPrompt, input.maxOriginalChars ?? 1_800),
          "",
        ]
      : []),
    "Intervention rules:",
    "- Treat this note as a correction or narrowing instruction, not a replacement for the original objective.",
    "- Improve the final output quality: satisfy the exact requested shape, cite concrete evidence, and separate facts from uncertainty.",
    "- If the current attempt is already far enough along, reuse its valid evidence instead of restarting broad exploration.",
    ...modeGuidance,
  ].join("\n");
};
