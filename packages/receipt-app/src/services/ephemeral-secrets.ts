const DEFAULT_TTL_MS = 60 * 60_000;
const MAX_TTL_MS = 4 * 60 * 60_000;

type SecretEntry = {
  readonly value: string;
  readonly expiresAt: number;
};

const secrets = new Map<string, SecretEntry>();

const now = (): number => Date.now();

const purgeExpiredSecrets = (): void => {
  const current = now();
  for (const [id, entry] of secrets.entries()) {
    if (entry.expiresAt <= current) secrets.delete(id);
  }
};

const normalizeSecretId = (id: string): string => {
  const normalized = id.trim();
  if (!/^[A-Za-z0-9._:-]{1,200}$/.test(normalized)) {
    throw new Error("invalid ephemeral secret id");
  }
  return normalized;
};

export const putReceiptEphemeralSecret = (input: {
  readonly id: string;
  readonly value: string;
  readonly ttlMs?: number;
}): void => {
  const id = normalizeSecretId(input.id);
  const value = input.value.trim();
  if (!value) throw new Error("ephemeral secret value is required");
  const ttlMs = Math.max(
    1_000,
    Math.min(Math.floor(input.ttlMs ?? DEFAULT_TTL_MS), MAX_TTL_MS),
  );
  purgeExpiredSecrets();
  secrets.set(id, {
    value,
    expiresAt: now() + ttlMs,
  });
};

export const getReceiptEphemeralSecret = (id: string | undefined): string | undefined => {
  if (!id?.trim()) return undefined;
  purgeExpiredSecrets();
  const normalized = normalizeSecretId(id);
  const entry = secrets.get(normalized);
  if (!entry) return undefined;
  if (entry.expiresAt <= now()) {
    secrets.delete(normalized);
    return undefined;
  }
  return entry.value;
};

export const deleteReceiptEphemeralSecret = (id: string | undefined): void => {
  if (!id?.trim()) return;
  secrets.delete(normalizeSecretId(id));
};

export const clearReceiptEphemeralSecretsForTest = (): void => {
  secrets.clear();
};
