import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export type ReceiptConnectJwtClaims = {
  readonly iss: "receipt";
  readonly aud: "receipt-connect";
  readonly sub: string;
  readonly sid?: string;
  readonly org_id?: string;
  readonly iat: number;
  readonly exp: number;
  readonly jti: string;
};

const DEFAULT_RECEIPT_CONNECT_JWT_TTL_SECONDS = 12 * 60 * 60;

const textEncoder = new TextEncoder();

const base64UrlEncode = (value: string | Uint8Array): string => {
  const bytes = typeof value === "string" ? textEncoder.encode(value) : value;
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
};

const base64UrlDecode = (value: string): string => {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(
    normalized.length + (4 - normalized.length % 4) % 4,
    "=",
  );
  return Buffer.from(padded, "base64").toString("utf-8");
};

const signJwtInput = (input: string, secret: string): string =>
  base64UrlEncode(createHmac("sha256", secret).update(input).digest());

export const readReceiptConnectJwtSecret = (): string | undefined => {
  const raw =
    process.env.RECEIPT_CONNECT_JWT_SECRET?.trim()
    || process.env.BETTER_AUTH_SECRET?.trim();
  return raw || undefined;
};

export const issueReceiptConnectJwt = (input: {
  readonly userId: string;
  readonly organizationId?: string | null;
  readonly sessionId?: string | null;
  readonly nowSeconds?: number;
  readonly ttlSeconds?: number;
  readonly secret?: string;
}): string => {
  const secret = input.secret?.trim() || readReceiptConnectJwtSecret();
  if (!secret) {
    throw new Error("RECEIPT_CONNECT_JWT_SECRET or BETTER_AUTH_SECRET is required");
  }
  const userId = input.userId.trim();
  if (!userId) throw new Error("userId is required to issue receipt connect JWT");
  const now = Math.floor(input.nowSeconds ?? Date.now() / 1000);
  const ttl = Math.max(60, Math.floor(input.ttlSeconds ?? DEFAULT_RECEIPT_CONNECT_JWT_TTL_SECONDS));
  const claims: ReceiptConnectJwtClaims = {
    iss: "receipt",
    aud: "receipt-connect",
    sub: userId,
    ...(input.sessionId?.trim() ? { sid: input.sessionId.trim() } : {}),
    ...(input.organizationId?.trim() ? { org_id: input.organizationId.trim() } : {}),
    iat: now,
    exp: now + ttl,
    jti: randomUUID(),
  };
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${header}.${payload}`;
  return `${signingInput}.${signJwtInput(signingInput, secret)}`;
};

export const verifyReceiptConnectJwt = (input: {
  readonly token: string;
  readonly nowSeconds?: number;
  readonly secret?: string;
}): ReceiptConnectJwtClaims | undefined => {
  const secret = input.secret?.trim() || readReceiptConnectJwtSecret();
  if (!secret) return undefined;
  const parts = input.token.trim().split(".");
  if (parts.length !== 3) return undefined;
  const [headerPart, payloadPart, signaturePart] = parts;
  if (!headerPart || !payloadPart || !signaturePart) return undefined;
  const signingInput = `${headerPart}.${payloadPart}`;
  const expected = signJwtInput(signingInput, secret);
  const expectedBuffer = Buffer.from(expected, "utf-8");
  const providedBuffer = Buffer.from(signaturePart, "utf-8");
  if (
    expectedBuffer.length !== providedBuffer.length ||
    !timingSafeEqual(expectedBuffer, providedBuffer)
  ) {
    return undefined;
  }

  let header: unknown;
  let claims: unknown;
  try {
    header = JSON.parse(base64UrlDecode(headerPart)) as unknown;
    claims = JSON.parse(base64UrlDecode(payloadPart)) as unknown;
  } catch {
    return undefined;
  }
  const headerRecord = header && typeof header === "object" && !Array.isArray(header)
    ? header as Record<string, unknown>
    : undefined;
  const record = claims && typeof claims === "object" && !Array.isArray(claims)
    ? claims as Record<string, unknown>
    : undefined;
  if (!headerRecord || headerRecord.alg !== "HS256" || headerRecord.typ !== "JWT") {
    return undefined;
  }
  if (
    !record ||
    record.iss !== "receipt" ||
    record.aud !== "receipt-connect" ||
    typeof record.sub !== "string" ||
    !record.sub.trim() ||
    typeof record.iat !== "number" ||
    typeof record.exp !== "number" ||
    typeof record.jti !== "string"
  ) {
    return undefined;
  }
  const now = Math.floor(input.nowSeconds ?? Date.now() / 1000);
  if (record.exp <= now) return undefined;
  return {
    iss: "receipt",
    aud: "receipt-connect",
    sub: record.sub,
    sid: typeof record.sid === "string" ? record.sid : undefined,
    org_id: typeof record.org_id === "string" ? record.org_id : undefined,
    iat: record.iat,
    exp: record.exp,
    jti: record.jti,
  };
};
