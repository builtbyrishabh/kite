import { fingerprint } from "../core/review.ts";
import { safeStorage } from "electron";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { createComposio } from "../integrations/composio/index.ts";
import type { MailSettings } from "../core/commands.ts";

const field = z.string().trim().min(1).max(500);
const config = z.strictObject({ apiKey: field, userId: field, connectedAccountId: field, digestRecipient: z.email() });

function connect(value: unknown) {
  const options = config.parse(value);
  return { mail: createComposio(options), recipient: options.digestRecipient, mailboxId: fingerprint([options.userId, options.connectedAccountId]) };
}

export function isManagedMail() {
  return ["COMPOSIO_API_KEY", "COMPOSIO_USER_ID", "COMPOSIO_CONNECTED_ACCOUNT_ID", "KITE_DIGEST_RECIPIENT"]
    .some(key => process.env[key] !== undefined);
}

export async function loadMail(file: string, demo: boolean) {
  if (demo) return { mail: createComposio() };
  try {
    if (isManagedMail()) return { managedMail: true, ...connect({
      apiKey: process.env.COMPOSIO_API_KEY, userId: process.env.COMPOSIO_USER_ID,
      connectedAccountId: process.env.COMPOSIO_CONNECTED_ACCOUNT_ID,
      digestRecipient: process.env.KITE_DIGEST_RECIPIENT,
    }) };
    if (!existsSync(file)) return { mail: createComposio() };
    const secret = await safeStorage.decryptStringAsync(readFileSync(file));
    return connect(JSON.parse(secret.result));
  } catch {
    // Never expose decryption errors, paths or invalid configuration to the renderer.
    return { managedMail: isManagedMail() };
  }
}

export async function saveMail(file: string, input: MailSettings | null) {
  if (input === null) {
    rmSync(file, { force: true });
    return { mail: createComposio(), recipient: undefined, mailboxId: undefined };
  }
  const options = config.safeParse(input);
  if (!options.success) throw new Error("Check your Composio IDs, key and email.");
  const connection = connect(options.data);
  if (!await safeStorage.isAsyncEncryptionAvailable() ||
    (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")) {
    throw new Error("Encrypted storage unavailable.");
  }
  const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(options.data));
  writeFileSync(file + ".tmp", encrypted, { mode: 0o600 });
  renameSync(file + ".tmp", file);
  return connection;
}
