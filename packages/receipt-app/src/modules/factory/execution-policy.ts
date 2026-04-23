import type { FactoryExecutionPath } from "./types";

export const FACTORY_EXECUTION_POLICY = {
  defaultPath: "computer",
  allowedPaths: ["computer"],
  allowDirectSidecars: false,
} as const satisfies {
  readonly defaultPath: FactoryExecutionPath;
  readonly allowedPaths: readonly FactoryExecutionPath[];
  readonly allowDirectSidecars: boolean;
};

export const resolveFactoryExecutionPath = (_value?: unknown): FactoryExecutionPath =>
  FACTORY_EXECUTION_POLICY.defaultPath;

export const factoryDirectSidecarsAllowed = (): boolean =>
  FACTORY_EXECUTION_POLICY.allowDirectSidecars;
