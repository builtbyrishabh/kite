import { z } from "zod";
import { buyerRequest } from "../../core/leads.ts";
import { publicOpeningUrl } from "../../core/opening-key.ts";
import type { Listing } from "../../core/ports.ts";
import type { Feed } from "./http.ts";
import { link, plainText } from "./normalize.ts";

const website = "https://mastodon.social";
const statusId = z.string().regex(/^[1-9]\d{0,23}$/);
const status = z.object({
  id: statusId, visibility: z.enum(["public", "unlisted", "private", "direct"]),
  deleted_at: z.iso.datetime({ offset: true }).nullish(),
});
const post = status.extend({
  url: link, uri: link.optional(), content: z.string().max(20000),
  created_at: z.iso.datetime({ offset: true }), sensitive: z.boolean().optional(),
  reblog: z.null(), quote: z.null().optional(), in_reply_to_id: z.null(), in_reply_to_account_id: z.null().optional(),
  account: z.object({ acct: z.string().max(300).regex(/^\w{1,64}(?:@[\w.-]+)?$/), bot: z.boolean().optional() }),
});

// A remote post has its own ID on its home server and a different lookup ID here.
function original(p: z.infer<typeof post>) {
  const [account, host = "mastodon.social"] = p.account.acct.toLowerCase().split("@");
  const url = new URL(p.url);
  const id = url.pathname.match(/^\/@\w+\/([1-9]\d{0,23})$/)?.[1];
  if (!id || !publicOpeningUrl(p.url) || p.url.toLowerCase() !== "https://" + host + "/@" + account + "/" + id) return false;
  if (url.origin === website ? id !== p.id : !p.uri) return false;
  return !p.uri || p.uri.toLowerCase() === url.origin + "/users/" + account + "/statuses/" + id;
}

const promoted = /#(?:forhire|hireme|opentowork|seekingwork|jobseeker)\b|\bhiring (?:as|my services)\b/i;
const spam = /\b(?:pay to apply|(?:send|pay) (?:a )?deposit|(?:registration|processing|application) fee|easy money|quick cash|giveaway|guaranteed income)\b/i;
const discussion = /\bhiring (?:is|managers?|trends?|scams?|roundup)\b|\bhiring\b[^.!?\n]{0,75}\b(?:should|is not|is difficult)\b/i;
const contact = /@|%40|(?:https?|mailto|tel|sms):|www\.|\.(?!js\/)[a-z]{2,24}\//i;

function listing(p: z.infer<typeof post>): Listing | undefined {
  if (p.visibility !== "public" || p.deleted_at || p.sensitive || p.account.bot || /<blockquote\b/i.test(p.content)) return;
  const age = Date.now() - Date.parse(p.created_at);
  if (age < 0 || age > 7 * 86_400_000) return;
  // Keep "we're #hiring" in a sentence, but don't turn the feed tag into evidence.
  const description = plainText(p.content)
    .replace(/^[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D ]+/gmu, "")
    .replace(/\b(we(?:['’]re| are)|i(?:['’]m| am)|our team is) #hiring\b/gi, "$1 hiring")
    .replace(/(^|\s)#(?:hiring|getfedihired)\b[:!?–-]*/gi, "$1")
    .replace(/\+?\d(?:[ ().-]*\d){8,14}\b/g, "[contact in original post]")
    .replace(/\S+/g, word => contact.test(word) ? "[contact in original post]" : word)
    .trim();
  if (promoted.test(description) || spam.test(description) || discussion.test(description)) return;
  if (/\bhiring(?: now)?\W*$/i.test(description.replace(/#\w+|\[contact in original post\]/g, ""))) return;
  const buyer = buyerRequest(description.replace(/^at [^,!?]{1,50},\s+(?=we\b|our\b)/gim, "")
    .replace(/^(?:my|our) (?:team|company|employer|studio) (?:is|are) /gim, ""));
  if (!buyer) return;
  return {
    externalId: p.id, url: p.url, company: "Mastodon post #" + p.id,
    title: description.slice(description.indexOf(buyer.evidence)).replace(/\s+/g, " ").slice(0, 140),
    description, skills: [], publishedAt: p.created_at, salary: buyer.salary,
    location: "Not specified", workMode: buyer.workMode, kind: buyer.project ? "contract" : "unknown",
  };
}

export function social(tag: "hiring" | "freelance" | "getfedihired"): Feed {
  return {
    id: "social-" + tag, name: "Mastodon · #" + tag, website,
    async read(get) {
      const rows = z.array(z.unknown()).parse(await get(website + "/api/v1/timelines/tag/" + tag + "?limit=40"));
      return rows.flatMap(row => {
        const p = post.safeParse(row).data;
        return p && original(p) ? listing(p) ?? [] : [];
      });
    },
    async lookup(id, get) {
      if (!statusId.safeParse(id).success) throw new Error("Invalid Mastodon status identifier.");
      const response = await get(website + "/api/v1/statuses/" + id);
      if (response === null) return null;
      const state = status.safeParse(response).data;
      if (!state || state.id !== id) throw new Error("Could not confirm the same Mastodon post.");
      if (state.visibility !== "public" || state.deleted_at) return null;
      const p = post.safeParse(response).data;
      if (!p || !original(p)) throw new Error("Could not confirm the original Mastodon post.");
      return listing(p) ?? null;
    },
  };
}
