import { z } from "zod";
import type { SourceConnections } from "../../core/source-session.ts";
import { reddit } from "./reddit.ts";
import { firecrawl } from "./web-search.ts";

const posting = "https://job-boards.greenhouse.io/cedarworks/jobs/4821";

export function demoConnections(): SourceConnections {
  const community = reddit({ clientId: "offline", clientSecret: "sample", userAgent: "Kite demo" }, async url => {
    if (url.endsWith("/access_token")) return Response.json({ token_type: "bearer", expires_in: 3600, access_token: "sample" });
    const subreddit = new URL(url).pathname.split("/")[2]?.toLowerCase();
    const post = (id: string, title: string, selftext: string) => ({
      kind: "t3", data: { id, title, selftext, subreddit, subreddit_type: "public", author: "sample",
        created_utc: Math.floor(Date.now() / 1000) - 9000, over_18: false, stickied: false },
    });
    const children = subreddit === "forhire" ? [
      post("ab12", "Need someone to fix a Next.js checkout", "Our AI assistant loses orders on retry. Paid TypeScript project, remote worldwide. Budget USD 2,000. Share a similar project in the thread."),
      post("cd34", "[For hire] Full-stack AI engineer", "I build TypeScript apps and am looking for a new project."),
    ] : subreddit === "remotejobs" ? [
      post("ef56", "[Hiring] Full-stack engineer for our AI team", "Full-time, remote worldwide. Build AI agents in TypeScript and React. Apply using the form in the post."),
    ] : [];
    return Response.json({ kind: "Listing", data: { children } });
  });
  const web = firecrawl(undefined, async (_, options) => {
    const { query } = z.object({ query: z.string() }).parse(JSON.parse(String(options.body)));
    const hits = query.includes("site:jobs.ashbyhq.com")
      ? [{ url: posting, title: "Full-stack AI Engineer · Cedar Works",
        description: "Build tools for support teams. Remote worldwide. View this opening on Greenhouse." }]
      : query.includes("request for proposals")
        ? [{ url: "https://studio.example.org/brief", title: "Seeking a freelancer for a support dashboard",
          description: "We need a TypeScript contractor to improve the way operators investigate failed tasks. See the project brief for terms." }]
        : query.includes('"Cirrus Studio"') ? [{ url: "https://studio.example.org/team", title: "Cirrus Studio · AI Workflow Developer",
          description: "We’re looking for help with our dashboard. Project owner: Jo Silva." }]
        : [{ url: "https://studio.example.org/team", title: "Our team and open roles",
          description: "Mira Vale leads engineering. The careers page lists each role’s hiring contact." }];
    return Response.json({ success: true, data: { web: hits } });
  });
  return { community, web };
}

export function sampleBoard() {
  const date = new Date(Date.now() - 3_600_000).toISOString();
  return [{
    id: 4821, internal_job_id: 9321, company_name: "Cedar Works", title: "Full-stack AI Engineer",
    absolute_url: posting, updated_at: date, first_published: date, location: { name: "Remote worldwide" },
    content: "<p>Build a TypeScript dashboard for retrying failed AI workflows with Next.js and React.</p>" +
      "<p>Hiring manager: Mira Vale.</p><p>Apply through the form with an example of an operator tool you shipped.</p>",
  }];
}
