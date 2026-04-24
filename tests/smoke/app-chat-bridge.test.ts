import { test, expect } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { getReceiptDb } from "../../packages/receipt-app/src/db/client";
import {
  appChatSessionStream,
  recordChatTurnCompleted,
} from "../../apps/start/src/lib/backend/receipt/chat-bridge";

const mkTmp = async (label: string): Promise<string> =>
  fs.mkdtemp(path.join(os.tmpdir(), `${label}-`));

test("app chat bridge does not duplicate completed chat receipts when the same run settles twice", async () => {
  const dataDir = await mkTmp("receipt-chat-bridge-idempotent");
  const threadId = "thread-1";
  const runId = "run-1";
  const sessionStream = appChatSessionStream(threadId);
  const runStream = `${sessionStream}/runs/${encodeURIComponent(runId)}`;

  try {
    await recordChatTurnCompleted({
      dataDir,
      threadId,
      runId,
      assistantText: "Final answer.",
    });
    await recordChatTurnCompleted({
      dataDir,
      threadId,
      runId,
      assistantText: "Final answer.",
    });

    const db = getReceiptDb(dataDir);
    const rows = db.read(() =>
      db.sqlite.query(`
        SELECT stream, event_type AS eventType, count(*) AS count
        FROM receipts
        GROUP BY stream, event_type
        ORDER BY stream, event_type
      `).all(),
    ) as ReadonlyArray<{
      readonly stream: string;
      readonly eventType: string;
      readonly count: number;
    }>;

    expect(rows).toEqual([
      { stream: sessionStream, eventType: "response.finalized", count: 1 },
      { stream: sessionStream, eventType: "run.status", count: 1 },
      { stream: runStream, eventType: "response.finalized", count: 1 },
      { stream: runStream, eventType: "run.status", count: 1 },
    ]);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
