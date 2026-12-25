import type { Publisher } from "../core/ports.ts";

export function linkedIn(member: string | undefined, token: string | undefined): Publisher | undefined {
  if (!member || !/^[\w-]{1,100}$/.test(member) || !token) return;
  return {
    member,
    async publish(text, signal) {
      const response = await fetch("https://api.linkedin.com/v2/ugcPosts", {
        method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        headers: { authorization: "Bearer " + token, "content-type": "application/json", "X-Restli-Protocol-Version": "2.0.0" },
        body: JSON.stringify({
          author: "urn:li:person:" + member, lifecycleState: "PUBLISHED",
          specificContent: { "com.linkedin.ugc.ShareContent": {
            shareCommentary: { text }, shareMediaCategory: "NONE",
          } },
          visibility: { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" },
        }),
      });
      const id = response.headers.get("x-restli-id");
      if (response.status !== 201 || !id) throw new Error("LinkedIn publication unconfirmed.");
      return id;
    },
  };
}
