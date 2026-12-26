import { safeStorage } from "electron";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

export async function loadSecret(file: string): Promise<unknown> {
  const secret = await safeStorage.decryptStringAsync(readFileSync(file));
  return JSON.parse(secret.result);
}

export async function saveSecret(file: string, value: object | null) {
  if (value === null) {
    rmSync(file, { force: true });
    return;
  }
  if (!await safeStorage.isAsyncEncryptionAvailable() ||
    (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")) {
    throw new Error("Encrypted storage unavailable.");
  }
  const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(value));
  const temp = file + "." + crypto.randomUUID() + ".tmp";
  try {
    writeFileSync(temp, encrypted, { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}
