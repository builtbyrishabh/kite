import { app } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { SourceConnections } from "../core/source-session.ts";
import { reddit } from "../integrations/sources/reddit.ts";
import { firecrawl } from "../integrations/sources/web-search.ts";
import { demoConnections } from "../integrations/sources/demo-discovery.ts";
import { loadSecret, saveSecret } from "./vault.ts";

const token = z.string().trim().regex(/^[a-zA-Z0-9_.~-]{1,512}$/);
const client = z.strictObject({
  clientId: token, clientSecret: token, username: z.string().trim().regex(/^[a-zA-Z0-9_-]{3,20}$/),
  approved: z.literal(true),
});
const web = z.strictObject({ apiKey: token });
const connection = z.discriminatedUnion("platform", [
  z.strictObject({ platform: z.literal("reddit"), credentials: client.nullable() }),
  z.strictObject({ platform: z.literal("web"), credentials: web.nullable() }),
]);

export async function loadSources(home: string, sample: boolean): Promise<SourceConnections> {
  if (sample) return demoConnections();
  const redditFile = join(home, "reddit.enc"), webFile = join(home, "web.enc");
  const sources: SourceConnections = {};
  if (existsSync(redditFile)) {
    try {
      const { clientId, clientSecret, username } = client.parse(await loadSecret(redditFile));
      sources.community = reddit({ clientId, clientSecret, userAgent:
        process.platform + ":app.kite.desktop:v" + app.getVersion() + " (by /u/" + username + ")" });
    } catch { sources.community = "locked"; }
  }
  try {
    const key = existsSync(webFile) ? web.parse(await loadSecret(webFile)).apiKey : undefined;
    sources.web = firecrawl(key);
    sources.keyed = Boolean(key);
  } catch { sources.web = "locked"; }
  return sources;
}

export async function saveSource(home: string, value: unknown) {
  const { platform, credentials } = connection.parse(value);
  await saveSecret(join(home, platform + ".enc"), credentials);
  return loadSources(home, false);
}
