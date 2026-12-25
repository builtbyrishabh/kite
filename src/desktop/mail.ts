import { fingerprint } from "../core/review.ts";
import { existsSync } from "node:fs";
import { loadSecret, saveSecret } from "./vault.ts";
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
    return connect(await loadSecret(file));
  } catch {
    // Never expose decryption errors, paths or invalid configuration to the renderer.
    return { managedMail: isManagedMail() };
  }
}

export async function saveMail(file: string, input: MailSettings | null) {
  if (input === null) {
    await saveSecret(file, null);
    return { mail: createComposio(), recipient: undefined, mailboxId: undefined };
  }
  const options = config.safeParse(input);
  if (!options.success) throw new Error("Check your Composio IDs, key and email.");
  const connection = connect(options.data);
  await saveSecret(file, options.data);
  return connection;
}
