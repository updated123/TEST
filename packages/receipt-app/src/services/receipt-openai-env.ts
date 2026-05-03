import fs from "node:fs/promises";
import path from "node:path";

const SECRET_DIR = "secrets";
const OPENAI_KEY_FILE = "openai-api-key";

const secretPath = (dataDir: string): string =>
  path.join(dataDir, SECRET_DIR, OPENAI_KEY_FILE);

export const writeReceiptOpenAiApiKey = async (input: {
  readonly dataDir: string;
  readonly apiKey: string;
}): Promise<void> => {
  const apiKey = input.apiKey.trim();
  if (!apiKey) return;

  const filePath = secretPath(input.dataDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  await fs.chmod(path.dirname(filePath), 0o700).catch(() => undefined);
  await fs.writeFile(filePath, `${apiKey}\n`, {
    encoding: "utf-8",
    mode: 0o600,
  });
  await fs.chmod(filePath, 0o600).catch(() => undefined);
};

export const readReceiptOpenAiApiKey = async (
  dataDir: string,
): Promise<string | undefined> => {
  const value = await fs.readFile(secretPath(dataDir), "utf-8")
    .catch(() => "");
  const apiKey = value.trim();
  return apiKey || undefined;
};
