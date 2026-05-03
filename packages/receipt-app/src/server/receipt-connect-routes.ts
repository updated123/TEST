import type { Hono } from "hono";
import { upgradeWebSocket } from "hono/bun";

import { json } from "../framework/http";
import {
  parseReceiptConnectCapabilityManifest,
} from "../services/receipt-connect-command-proxy";
import type {
  ReceiptConnectCapabilityStatus,
  ReceiptConnectGateway,
} from "../services/receipt-connect-command-proxy";
import {
  verifyReceiptConnectJwt,
} from "../services/receipt-connect-auth-token";

class BadReceiptConnectJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadReceiptConnectJsonError";
  }
}

const readRecordBody = async (req: Request): Promise<Record<string, unknown>> => {
  const rawText = await req.text();
  if (!rawText.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new BadReceiptConnectJsonError("Malformed JSON body");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BadReceiptConnectJsonError("Request body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
};

type ReceiptConnectAuthorization = {
  readonly trusted: boolean;
  readonly userId?: string;
  readonly organizationId?: string;
};

const bearerTokenFromAuthorization = (authorization: string | null): string | undefined => {
  const trimmed = authorization?.trim();
  if (!trimmed) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(trimmed);
  return match?.[1]?.trim();
};

const authorizeReceiptConnectRequest = (req: Request): ReceiptConnectAuthorization | undefined => {
  const url = new URL(req.url);
  const token =
    bearerTokenFromAuthorization(req.headers.get("authorization"))
    || req.headers.get("x-receipt-connect-token")?.trim()
    || url.searchParams.get("token")?.trim()
    || undefined;
  if (token) {
    const claims = verifyReceiptConnectJwt({ token });
    if (claims) {
      return {
        trusted: false,
        userId: claims.sub,
        organizationId: claims.org_id,
      };
    }
  }
  return undefined;
};

const parseCapabilities = (
  raw: string | undefined,
): Readonly<Record<string, ReceiptConnectCapabilityStatus>> => {
  if (!raw?.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const capabilities: Record<string, ReceiptConnectCapabilityStatus> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!/^[a-zA-Z0-9._+-]+$/.test(key)) continue;
    const record = value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : undefined;
    capabilities[key] = {
      command: typeof record?.command === "string" ? record.command : key,
      path: typeof record?.path === "string" ? record.path : undefined,
    };
  }
  return capabilities;
};

const parseCapabilityManifestQuery = (
  raw: string | undefined,
): ReturnType<typeof parseReceiptConnectCapabilityManifest> => {
  if (!raw?.trim()) return undefined;
  try {
    return parseReceiptConnectCapabilityManifest(JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
};

export const registerReceiptConnectRoutes = (input: {
  readonly app: Hono;
  readonly gateway: ReceiptConnectGateway;
}): void => {
  const { app, gateway } = input;

  // Receipt Connect is a relay only. The server tracks user-scoped websocket
  // sessions and forwards argv requests; credentialed CLI processes execute on
  // the user's `receipt connect` machine, not inside the hosted Receipt runtime.
  app.get(
    "/connect/ws",
    upgradeWebSocket(async (c) => {
      const authorization = authorizeReceiptConnectRequest(c.req.raw);
      if (!authorization) {
        return {
          onOpen(_event, ws) {
            ws.close(1008, "unauthorized");
          },
        };
      }
      const userId = authorization.userId ?? c.req.query("userId")?.trim();
      if (!userId) {
        return {
          onOpen(_event, ws) {
            ws.close(1008, "missing userId");
          },
        };
      }
      const sessionId =
        c.req.query("sessionId")?.trim()
        || `conn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const manifest = parseCapabilityManifestQuery(c.req.query("manifest"));
      const capabilities = manifest?.capabilities ?? parseCapabilities(c.req.query("capabilities"));

      return {
        onOpen(_event, ws) {
          gateway.register({
            userId,
            organizationId: authorization.organizationId ?? manifest?.organizationId,
            sessionId,
            capabilities,
            socket: {
              send: (data) => {
                ws.send(data);
              },
            },
          });
        },
        onMessage(event) {
          gateway.handleClientMessage(sessionId, event.data);
        },
        onClose() {
          gateway.unregister(sessionId);
        },
        onError() {
          gateway.unregister(sessionId);
        },
      };
    }),
  );

  app.get("/connect/capabilities", async (c) => {
    const authorization = authorizeReceiptConnectRequest(c.req.raw);
    if (!authorization) {
      return json(401, { ok: false, error: "unauthorized" });
    }
    const userId = authorization.userId ?? c.req.query("userId")?.trim();
    if (!userId) {
      return json(400, { ok: false, error: "userId is required" });
    }
    return json(200, {
      ok: true,
      capabilities: gateway.activeCapabilities(userId),
      manifest: gateway.manifest(userId),
      sessions: gateway.snapshot(userId),
    });
  });

  app.post("/connect/commands", async (c) => {
    const authorization = authorizeReceiptConnectRequest(c.req.raw);
    if (!authorization) {
      return json(401, { ok: false, error: "unauthorized" });
    }
    let body: Record<string, unknown>;
    try {
      body = await readRecordBody(c.req.raw);
    } catch (error) {
      if (error instanceof BadReceiptConnectJsonError) {
        return json(400, { ok: false, error: error.message });
      }
      throw error;
    }
    const userId = authorization.userId
      ?? (typeof body.userId === "string" ? body.userId.trim() : "");
    if (!userId) {
      return json(400, { ok: false, error: "userId is required" });
    }
    const capability = typeof body.capability === "string" ? body.capability : "";
    const argv = Array.isArray(body.argv) && body.argv.every((item) => typeof item === "string")
      ? body.argv
      : [];
    try {
      const result = await gateway.execute({
        userId,
        capability,
        argv,
        timeoutMs: typeof body.timeoutMs === "number" ? body.timeoutMs : undefined,
      });
      return json(200, { ok: true, ...result });
    } catch (error) {
      return json(409, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
};
