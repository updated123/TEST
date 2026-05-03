import { randomBytes } from "node:crypto";
import http from "node:http";
import { spawn } from "node:child_process";

import { normalizeReceiptConnectServerUrl } from "./receipt-connect-command-proxy";

export type ReceiptConnectCliLoginResult = {
  readonly token: string;
  readonly userId?: string;
  readonly organizationId?: string;
};

const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60_000;

const openExternalUrl = (url: string): void => {
  const command = process.platform === "darwin"
    ? "open"
    : process.platform === "win32"
      ? "cmd"
      : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
};

export const loginReceiptConnectCli = async (input: {
  readonly serverUrl?: string;
  readonly authUrl?: string;
  readonly timeoutMs?: number;
  readonly onStatus?: (message: string) => void;
}): Promise<ReceiptConnectCliLoginResult> => {
  const state = randomBytes(16).toString("hex");
  const timeoutMs = input.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;

  return await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | undefined, result?: ReceiptConnectCliLoginResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close();
      if (error) {
        reject(error);
      } else {
        resolve(result!);
      }
    };

    const timer = setTimeout(() => {
      finish(new Error("receipt connect login timed out"));
    }, timeoutMs);
    timer.unref?.();

    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not found");
        return;
      }
      const returnedState = url.searchParams.get("state")?.trim();
      const token = url.searchParams.get("token")?.trim();
      if (!returnedState || returnedState !== state || !token) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Receipt Connect login failed. You can close this tab.");
        finish(new Error("receipt connect login callback was invalid"));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<!doctype html><title>Receipt Connect</title><p>Receipt Connect is authenticated. You can close this tab.</p>");
      finish(undefined, {
        token,
        userId: url.searchParams.get("userId")?.trim() || undefined,
        organizationId: url.searchParams.get("organizationId")?.trim() || undefined,
      });
    });

    server.once("error", (error) => {
      finish(error instanceof Error ? error : new Error(String(error)));
    });

    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        finish(new Error("failed to start receipt connect login callback"));
        return;
      }
      const callback = `http://127.0.0.1:${address.port}/callback`;
      const authUrl = new URL(`${normalizeReceiptConnectServerUrl(input.authUrl ?? input.serverUrl)}/api/receipt-connect/cli-login`);
      authUrl.searchParams.set("callback", callback);
      authUrl.searchParams.set("state", state);
      input.onStatus?.(`Open this URL to authenticate Receipt Connect:\n${authUrl.toString()}`);
      openExternalUrl(authUrl.toString());
    });
  });
};
