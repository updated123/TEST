import { describe, expect, it } from "bun:test";

import {
  issueReceiptConnectJwt,
  verifyReceiptConnectJwt,
} from "./receipt-connect-auth-token";

describe("Receipt Connect JWT", () => {
  it("round-trips app-issued user and organization claims", () => {
    const token = issueReceiptConnectJwt({
      userId: "user-1",
      organizationId: "org-1",
      sessionId: "session-1",
      nowSeconds: 1_000,
      ttlSeconds: 600,
      secret: "test-secret",
    });

    expect(verifyReceiptConnectJwt({
      token,
      nowSeconds: 1_100,
      secret: "test-secret",
    })).toMatchObject({
      iss: "receipt",
      aud: "receipt-connect",
      sub: "user-1",
      org_id: "org-1",
      sid: "session-1",
    });
  });

  it("rejects expired or incorrectly signed tokens", () => {
    const token = issueReceiptConnectJwt({
      userId: "user-1",
      nowSeconds: 1_000,
      ttlSeconds: 600,
      secret: "test-secret",
    });

    expect(verifyReceiptConnectJwt({
      token,
      nowSeconds: 1_700,
      secret: "test-secret",
    })).toBeUndefined();
    expect(verifyReceiptConnectJwt({
      token,
      nowSeconds: 1_100,
      secret: "other-secret",
    })).toBeUndefined();
  });
});
