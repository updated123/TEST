import { describe, expect, it } from "bun:test";
import { Hono } from "hono";

import { createReceiptConnectGateway } from "../services/receipt-connect-command-proxy";
import { registerReceiptConnectRoutes } from "./receipt-connect-routes";

const createTestApp = () => {
  const app = new Hono();
  const gateway = createReceiptConnectGateway();
  registerReceiptConnectRoutes({ app, gateway });
  return { app, gateway };
};

describe("Receipt Connect routes", () => {
  it("requires user scope before exposing active capabilities", async () => {
    const { app, gateway } = createTestApp();
    gateway.register({
      sessionId: "session-user-1",
      userId: "user-1",
      capabilities: {
        aws: { command: "aws", path: "/usr/local/bin/aws" },
      },
      socket: { send: () => undefined },
    });

    const missingUser = await app.request("/connect/capabilities");
    expect(missingUser.status).toBe(400);

    const response = await app.request("/connect/capabilities?userId=user-1");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      capabilities: ["aws"],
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

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error: "userId is required",
    });
  });
});
