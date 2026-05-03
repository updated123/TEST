import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Hono } from "hono";

import { issueReceiptConnectJwt } from "../services/receipt-connect-auth-token";
import { createReceiptConnectGateway } from "../services/receipt-connect-command-proxy";
import { registerReceiptConnectRoutes } from "./receipt-connect-routes";

const createTestApp = () => {
  const app = new Hono();
  const gateway = createReceiptConnectGateway();
  registerReceiptConnectRoutes({ app, gateway });
  return { app, gateway };
};

const originalReceiptConnectJwtSecret = process.env.RECEIPT_CONNECT_JWT_SECRET;

beforeEach(() => {
  delete process.env.RECEIPT_CONNECT_JWT_SECRET;
});

afterEach(() => {
  if (originalReceiptConnectJwtSecret === undefined) {
    delete process.env.RECEIPT_CONNECT_JWT_SECRET;
  } else {
    process.env.RECEIPT_CONNECT_JWT_SECRET = originalReceiptConnectJwtSecret;
  }
});

describe("Receipt Connect routes", () => {
  it("rejects unauthenticated gateway reads", async () => {
    const { app } = createTestApp();

    const response = await app.request("/connect/capabilities?userId=user-1");

    expect(response.status).toBe(401);
  });

  it("requires user scope before exposing active capabilities", async () => {
    const { app, gateway } = createTestApp();
    process.env.RECEIPT_CONNECT_JWT_SECRET = "route-secret";
    const token = issueReceiptConnectJwt({
      userId: "user-1",
      secret: "route-secret",
    });
    gateway.register({
      sessionId: "session-user-1",
      userId: "user-1",
      organizationId: "org-1",
      capabilities: {
        aws: { command: "aws", path: "/usr/local/bin/aws" },
      },
      socket: { send: () => undefined },
    });

    const response = await app.request("/connect/capabilities", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      capabilities: ["aws"],
      manifest: {
        kind: "receipt-connect.capability-manifest",
        schemaVersion: 1,
        transport: "receipt-connect",
        userId: "user-1",
        organizationId: "org-1",
        status: "online",
        capabilities: {
          aws: {
            command: "aws",
            path: "/usr/local/bin/aws",
            source: "local-cli",
          },
        },
      },
    });
  });

  it("rejects command execution without user scope", async () => {
    const { app } = createTestApp();

    const response = await app.request("/connect/commands", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        capability: "aws",
        argv: ["sts", "get-caller-identity"],
      }),
    });

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error: "unauthorized",
    });
  });

  it("derives command scope from a signed Receipt Connect JWT", async () => {
    const { app, gateway } = createTestApp();
    const token = issueReceiptConnectJwt({
      userId: "jwt-user",
      secret: "route-secret",
    });
    gateway.register({
      sessionId: "session-jwt-user",
      userId: "jwt-user",
      capabilities: {
        aws: { command: "aws", path: "/usr/local/bin/aws" },
      },
      socket: {
        send: (data) => {
          const request = JSON.parse(data) as { readonly requestId: string };
          gateway.handleClientMessage("session-jwt-user", JSON.stringify({
            type: "command.result",
            requestId: request.requestId,
            exitCode: 0,
            stdout: "jwt-ok",
            stderr: "",
          }));
        },
      },
    });

    process.env.RECEIPT_CONNECT_JWT_SECRET = "route-secret";
    const response = await app.request("/connect/commands", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        userId: "other-user",
        capability: "aws",
        argv: ["sts", "get-caller-identity"],
      }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      sessionId: "session-jwt-user",
      stdout: "jwt-ok",
    });
  });
});
