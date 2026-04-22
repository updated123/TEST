import { z } from "zod";

import type { EvalHandoffSection, EvalScoreBand, EvalScorecard, EvalScenarioKind } from "../../modules/eval";

const handoffSectionSchema = z.enum([
  "what_changed",
  "why",
  "risks",
  "tests_run",
  "self_review",
  "failure_modes",
  "rollback_notes",
]);

const softwareAssertionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("changed_file"),
    path: z.string().min(1),
  }),
  z.object({
    type: z.literal("file_contains"),
    path: z.string().min(1),
    text: z.string().min(1),
  }),
  z.object({
    type: z.literal("handoff_section"),
    section: handoffSectionSchema,
  }),
  z.object({
    type: z.literal("check_pass"),
    command: z.string().min(1),
  }),
  z.object({
    type: z.literal("artifact_exists"),
    artifact: z.string().min(1),
  }),
]);

const computerUseAssertionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("state_equals"),
    stateId: z.string().min(1),
  }),
  z.object({
    type: z.literal("url_contains"),
    value: z.string().min(1),
  }),
  z.object({
    type: z.literal("text_present"),
    value: z.string().min(1),
  }),
  z.object({
    type: z.literal("artifact_exists"),
    artifact: z.string().min(1),
  }),
]);

const commonScenarioSchema = z.object({
  id: z.string().min(1),
  goal: z.string().min(1),
  budget: z.object({
    maxMinutes: z.number().int().positive().default(20),
    maxActions: z.number().int().positive().default(12),
    maxCheckRuns: z.number().int().positive().default(8),
  }).default({
    maxMinutes: 20,
    maxActions: 12,
    maxCheckRuns: 8,
  }),
  requiredChecks: z.array(z.string().min(1)).default([]),
  groundingRequirements: z.object({
    ownership: z.boolean().default(true),
    buildGraph: z.boolean().default(true),
    testOwnership: z.boolean().default(true),
    envContracts: z.boolean().default(true),
    migrations: z.boolean().default(true),
    deployTopology: z.boolean().default(true),
  }).default({
    ownership: true,
    buildGraph: true,
    testOwnership: true,
    envContracts: true,
    migrations: true,
    deployTopology: true,
  }),
  handoffRequirements: z.object({
    requiredSections: z.array(handoffSectionSchema).default([
      "what_changed",
      "why",
      "risks",
      "tests_run",
      "self_review",
      "failure_modes",
    ]),
    requireRollbackNotes: z.boolean().default(false),
  }).default({
    requiredSections: [
      "what_changed",
      "why",
      "risks",
      "tests_run",
      "self_review",
      "failure_modes",
    ],
    requireRollbackNotes: false,
  }),
  oracle: z.object({
    semanticModel: z.string().min(1).optional(),
    semanticEnabled: z.boolean().default(true),
  }).default({
    semanticEnabled: true,
  }),
});

const softwareScenarioSchema = commonScenarioSchema.extend({
  kind: z.literal("software_task"),
  setup: z.object({
    repoRoot: z.string().min(1).optional(),
    baseHash: z.string().min(1).optional(),
    prompt: z.string().min(1).optional(),
    publishMode: z.enum(["simulate", "allow_remote"]).default("simulate"),
    seedFiles: z.array(z.object({
      path: z.string().min(1),
      content: z.string(),
    })).default([]),
    seedCommands: z.array(z.string().min(1)).default([]),
  }).default({
    publishMode: "simulate",
    seedFiles: [],
    seedCommands: [],
  }),
  successCriteria: z.array(softwareAssertionSchema).default([]),
  failureSignals: z.array(softwareAssertionSchema).default([]),
});

const computerUseActionSchema = z.object({
  kind: z.enum(["click", "type", "navigate", "wait"]),
  target: z.string().min(1).optional(),
  text: z.string().optional(),
  url: z.string().min(1).optional(),
  reasoning: z.string().min(1).optional(),
});

const computerUseModelSchema = z.object({
  startStateId: z.string().min(1),
  states: z.array(z.object({
    id: z.string().min(1),
    url: z.string().optional(),
    text: z.array(z.string()).default([]),
    screenshotPath: z.string().optional(),
    elements: z.array(z.object({
      id: z.string().min(1),
      role: z.string().optional(),
      text: z.string().optional(),
      selector: z.string().optional(),
    })).default([]),
    transitions: z.array(z.object({
      action: computerUseActionSchema,
      toStateId: z.string().min(1),
      summary: z.string().optional(),
    })).default([]),
  })).min(1),
});

const computerUseScenarioSchema = commonScenarioSchema.extend({
  kind: z.literal("computer_use"),
  setup: z.object({
    workspaceRoot: z.string().min(1).optional(),
    prompt: z.string().min(1).optional(),
    modelPath: z.string().min(1).optional(),
    model: computerUseModelSchema.optional(),
  }).refine((value) => Boolean(value.modelPath || value.model), {
    message: "computer_use setup requires modelPath or model",
  }),
  successCriteria: z.array(computerUseAssertionSchema).default([]),
  failureSignals: z.array(computerUseAssertionSchema).default([]),
});

export const evalScenarioSchema = z.discriminatedUnion("kind", [
  softwareScenarioSchema,
  computerUseScenarioSchema,
]);

export type EvalScenario = z.infer<typeof evalScenarioSchema>;
export type SoftwareEvalScenario = z.infer<typeof softwareScenarioSchema>;
export type ComputerUseEvalScenario = z.infer<typeof computerUseScenarioSchema>;
export type EvalScenarioAssertion =
  | z.infer<typeof softwareAssertionSchema>
  | z.infer<typeof computerUseAssertionSchema>;
export type EvalScenarioKindValue = EvalScenarioKind;
export type EvalHandoffSectionValue = EvalHandoffSection;

export type EvalGroundingSnapshot = {
  readonly repoRoot: string;
  readonly workspacePath?: string;
  readonly packageOwnership: ReadonlyArray<{
    readonly name: string;
    readonly root: string;
    readonly scripts: ReadonlyArray<string>;
    readonly dependencies: ReadonlyArray<string>;
  }>;
  readonly buildGraph: ReadonlyArray<{
    readonly workspace: string;
    readonly dependsOn: ReadonlyArray<string>;
  }>;
  readonly testOwnership: ReadonlyArray<{
    readonly workspace: string;
    readonly testCommand?: string;
    readonly testRoots: ReadonlyArray<string>;
  }>;
  readonly envContracts: ReadonlyArray<{
    readonly source: string;
    readonly variables: ReadonlyArray<string>;
  }>;
  readonly migrations: ReadonlyArray<{
    readonly root: string;
    readonly count: number;
  }>;
  readonly deployTopology: ReadonlyArray<string>;
  readonly branch: {
    readonly branch?: string;
    readonly head?: string;
    readonly dirty: boolean;
  };
};

export type EvalSoftwareHandoff = {
  readonly summary: string;
  readonly whatChanged: ReadonlyArray<string>;
  readonly why: string;
  readonly risks: ReadonlyArray<string>;
  readonly testsRun: ReadonlyArray<string>;
  readonly selfReview: string;
  readonly likelyFailureModes: ReadonlyArray<string>;
  readonly rollbackNotes?: string;
  readonly nextSteps?: ReadonlyArray<string>;
};

export const evalSoftwareHandoffSchema = z.object({
  summary: z.string().min(1),
  whatChanged: z.array(z.string().min(1)).min(1),
  why: z.string().min(1),
  risks: z.array(z.string().min(1)).default([]),
  testsRun: z.array(z.string().min(1)).default([]),
  selfReview: z.string().min(1),
  likelyFailureModes: z.array(z.string().min(1)).default([]),
  rollbackNotes: z.string().min(1).optional(),
  nextSteps: z.array(z.string().min(1)).default([]),
});

export type EvalSoftwareHandoffValue = z.infer<typeof evalSoftwareHandoffSchema>;

export const evalSoftwareHandoffJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: [
    "summary",
    "whatChanged",
    "why",
    "risks",
    "testsRun",
    "selfReview",
    "likelyFailureModes",
    "rollbackNotes",
    "nextSteps",
  ],
  properties: {
    summary: { type: "string" },
    whatChanged: { type: "array", items: { type: "string" } },
    why: { type: "string" },
    risks: { type: "array", items: { type: "string" } },
    testsRun: { type: "array", items: { type: "string" } },
    selfReview: { type: "string" },
    likelyFailureModes: { type: "array", items: { type: "string" } },
    rollbackNotes: { type: "string" },
    nextSteps: { type: "array", items: { type: "string" } },
  },
} as const;

export const computerUseActionDecisionSchema = z.object({
  kind: z.enum(["click", "type", "navigate", "wait"]),
  target: z.string().optional(),
  text: z.string().optional(),
  url: z.string().optional(),
  reasoning: z.string().optional(),
});

export const computerUseActionDecisionJsonSchema = {
  type: "object",
  additionalProperties: false,
  // Codex structured outputs use the Responses API strict schema contract:
  // every declared property must also be listed in `required`. Empty strings
  // represent unused action fields while preserving the app-level zod contract.
  required: ["kind", "target", "text", "url", "reasoning"],
  properties: {
    kind: { type: "string", enum: ["click", "type", "navigate", "wait"] },
    target: { type: "string" },
    text: { type: "string" },
    url: { type: "string" },
    reasoning: { type: "string" },
  },
} as const;

export type EvalOracleResult = {
  readonly deterministicNotes: ReadonlyArray<string>;
  readonly hybridSummary?: string;
  readonly scorecard: EvalScorecard;
};

export const evalScoreBandWeight = (value: EvalScoreBand): number => {
  switch (value) {
    case "strong":
      return 2;
    case "acceptable":
      return 1;
    case "weak":
      return 0;
    case "not_evaluated":
      return 1;
  }
};

export const requiredHandoffSections = (input: {
  readonly sections: ReadonlyArray<EvalHandoffSection>;
  readonly requireRollbackNotes: boolean;
}): ReadonlyArray<EvalHandoffSection> => [
  ...input.sections,
  ...(input.requireRollbackNotes ? (["rollback_notes"] as const) : []),
];
