import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "bun:test";

import type { CodexExecutor, CodexRunInput } from "../../../adapters/codex-executor";
import {
  clearReceiptEphemeralSecretsForTest,
  putReceiptEphemeralSecret,
} from "../../../services/ephemeral-secrets";
import { verifyReceiptConnectJwt } from "../../../services/receipt-connect-auth-token";
import { runFactoryCodexJob } from "./codex-job";

const originalEnv = {
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
  RECEIPT_CONNECT_JWT_SECRET: process.env.RECEIPT_CONNECT_JWT_SECRET,
  RECEIPT_CONNECT_GATEWAY_URL: process.env.RECEIPT_CONNECT_GATEWAY_URL,
  RECEIPT_CONNECT_SERVER_URL: process.env.RECEIPT_CONNECT_SERVER_URL,
  RECEIPT_PROXY_SERVER_URL: process.env.RECEIPT_PROXY_SERVER_URL,
};

const restoreEnv = (): void => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
};

describe("runFactoryCodexJob", () => {
  afterEach(() => {
    restoreEnv();
    clearReceiptEphemeralSecretsForTest();
  });

  it("passes app-issued Receipt Connect transport env to the Codex executor", async () => {
    delete process.env.RECEIPT_CONNECT_GATEWAY_URL;
    delete process.env.RECEIPT_CONNECT_SERVER_URL;
    delete process.env.RECEIPT_PROXY_SERVER_URL;
    process.env.RECEIPT_CONNECT_JWT_SECRET = "test-receipt-connect-secret";

    const dataDir = await mkdtemp(path.join(os.tmpdir(), "receipt-codex-job-test-"));
    let codexInput: CodexRunInput | undefined;
    const executor: CodexExecutor = {
      async run(input) {
        codexInput = input;
        await writeFile(input.lastMessagePath, "done", "utf-8");
        await writeFile(input.stdoutPath, "", "utf-8");
        await writeFile(input.stderrPath, "", "utf-8");
        return {
          exitCode: 0,
          signal: null,
          stdout: "",
          stderr: "",
          lastMessage: "done",
        };
      },
    };

    try {
      await runFactoryCodexJob({
        dataDir,
        repoRoot: process.cwd(),
        jobId: "job_connect_env",
        prompt: "inspect aws",
        executor,
        payload: {
          userId: "user-connect",
          organizationId: "org-connect",
          receiptConnectGatewayUrl: "http://receipt-runtime.test/",
        },
      });

      expect(codexInput?.env?.RECEIPT_CONNECT_USER_ID).toBe("user-connect");
      expect(codexInput?.env?.RECEIPT_CONNECT_GATEWAY_URL).toBe("http://receipt-runtime.test/");
      const token = codexInput?.env?.RECEIPT_CONNECT_TOKEN;
      expect(token).toBeString();
      expect(verifyReceiptConnectJwt({ token: token ?? "" })).toMatchObject({
        sub: "user-connect",
        org_id: "org-connect",
        aud: "receipt-connect",
      });
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("resolves an ephemeral OpenAI API key reference for the Codex executor", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "receipt-codex-job-test-"));
    let codexInput: CodexRunInput | undefined;
    putReceiptEphemeralSecret({
      id: "openai:job_openai_env",
      value: "sk-test-openai-byok",
    });
    const executor: CodexExecutor = {
      async run(input) {
        codexInput = input;
        await writeFile(input.lastMessagePath, "done", "utf-8");
        await writeFile(input.stdoutPath, "", "utf-8");
        await writeFile(input.stderrPath, "", "utf-8");
        return {
          exitCode: 0,
          signal: null,
          stdout: "",
          stderr: "",
          lastMessage: "done",
        };
      },
    };

    try {
      await runFactoryCodexJob({
        dataDir,
        repoRoot: process.cwd(),
        jobId: "job_openai_env",
        prompt: "inspect aws",
        executor,
        payload: {
          userId: "user-connect",
          openAiApiKeySecretRef: "openai:job_openai_env",
        },
      });

      expect(codexInput?.env?.OPENAI_API_KEY).toBe("sk-test-openai-byok");
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
