import { createRuntime } from "@receipt/core/runtime";

import { sqliteBranchStore, sqliteReceiptStore } from "../../adapters/sqlite";
import type { ComputerUseEvent } from "../../modules/computer-use";
import type { EvalRunEvent } from "../../modules/eval";

type EvalReceiptEvent = EvalRunEvent | ComputerUseEvent;

type EvalEmitCmd = {
  readonly type: "emit";
  readonly event: EvalReceiptEvent;
  readonly eventId: string;
};

const createEvalReceiptRuntime = (dataDir: string) =>
  createRuntime<EvalEmitCmd, EvalReceiptEvent, { readonly ok: true }>(
    sqliteReceiptStore<EvalReceiptEvent>(dataDir),
    sqliteBranchStore(dataDir),
    (cmd) => [cmd.event],
    (state) => state,
    { ok: true },
  );

export const evalRunStream = (runId: string): string =>
  `eval/runs/${encodeURIComponent(runId)}`;

export const computerUseSessionStream = (sessionId: string): string =>
  `computer_use/sessions/${encodeURIComponent(sessionId)}`;

export const appendEvalReceipt = async (input: {
  readonly dataDir: string;
  readonly stream: string;
  readonly event: EvalReceiptEvent;
  readonly eventId: string;
}): Promise<void> => {
  const runtime = createEvalReceiptRuntime(input.dataDir);
  await runtime.execute(input.stream, {
    type: "emit",
    event: input.event,
    eventId: input.eventId,
  });
};

export const listEvalReceiptStreams = async (input: {
  readonly dataDir: string;
  readonly prefix?: string;
}): Promise<ReadonlyArray<string>> => {
  const runtime = createEvalReceiptRuntime(input.dataDir);
  return runtime.listStreams(input.prefix);
};

